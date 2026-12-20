import { randomBytes, randomInt } from 'node:crypto'
import { Server, type Socket } from 'socket.io'
import { z } from 'zod'
import {
  deviceSchema,
  signalSchema,
  type Device,
  type FromClient,
  type FromServer,
  type Invite,
  type Problem,
} from '../../shared/signaling.js'
import type { configuration } from './config.js'

type Peer = Socket<FromClient, FromServer>
type Session = {
  invite: Invite
  host: Peer
  device: Device
  guest?: { peer: Peer; device: Device; id: string }
  active: boolean
}
type Budget = { count: number; until: number }
const joinSchema = z.object({
  key: z.string().regex(/^(?:\d{6}|[\w-]{32})$/),
  device: deviceSchema,
})
const decideSchema = z.object({
  id: z.string().length(32),
  accept: z.boolean(),
})
const envelopeSchema = z.object({
  id: z.string().length(32),
  signal: signalSchema,
})
const token = () => randomBytes(24).toString('base64url')

export function registerSessions(
  io: Server<FromClient, FromServer>,
  config: ReturnType<typeof configuration>,
) {
  const codes = new Map<string, Session>()
  const tokens = new Map<string, Session>()
  const members = new Map<string, Session>()
  const budgets = new Map<string, Budget>()

  function allow(key: string, maximum: number, window = 60_000) {
    const now = Date.now()
    const budget = budgets.get(key)
    if (budget && budget.until > now) return ++budget.count <= maximum
    if (budgets.size >= 25_000) return false
    budgets.set(key, { count: 1, until: now + window })
    return true
  }

  function invalidate(session: Session) {
    codes.delete(session.invite.code)
    tokens.delete(session.invite.token)
  }

  function end(session: Session, reason: Problem, excluded?: Peer) {
    if (!session.active) invalidate(session)
    for (const peer of [session.host, session.guest?.peer]) {
      if (!peer) continue
      members.delete(peer.id)
      if (peer !== excluded) peer.emit('ended', reason)
    }
  }

  const timer = setInterval(() => {
    const now = Date.now()
    for (const session of codes.values()) {
      if (now >= session.invite.expires) end(session, 'expired')
    }
    for (const [key, budget] of budgets) {
      if (now >= budget.until) budgets.delete(key)
    }
  }, 1000)
  timer.unref()
  io.engine.on('close', () => clearInterval(timer))
  io.httpServer.once('close', () => clearInterval(timer))

  io.on('connection', (peer) => {
    const forwarded = peer.handshake.headers['x-forwarded-for']
    const ip =
      (config.trustProxy &&
        typeof forwarded === 'string' &&
        forwarded.split(',').at(-1)?.trim()) ||
      peer.handshake.address
    if (io.sockets.sockets.size > 4000 || !allow(`socket:${ip}`, 120)) {
      peer.disconnect(true)
      return
    }

    peer.on('host', (input, reply) => {
      if (typeof reply !== 'function') return
      if (!allow(`host:${ip}`, 15))
        return reply({ ok: false, error: 'limited' })
      const device = deviceSchema.safeParse(input)
      if (!device.success) return reply({ ok: false, error: 'invalid' })
      if (members.has(peer.id) || codes.size >= 2000)
        return reply({ ok: false, error: 'busy' })
      let code: string
      do {
        code = String(randomInt(1_000_000)).padStart(6, '0')
      } while (codes.has(code))
      const invite = { code, token: token(), expires: Date.now() + config.ttl }
      const session = { invite, host: peer, device: device.data, active: false }
      members.set(peer.id, session)
      codes.set(invite.code, session)
      tokens.set(invite.token, session)
      reply({ ok: true, value: invite })
    })

    peer.on('join', (input, reply) => {
      if (typeof reply !== 'function') return
      if (!allow(`join:${ip}`, 12))
        return reply({ ok: false, error: 'limited' })
      const parsed = joinSchema.safeParse(input)
      if (!parsed.success) return reply({ ok: false, error: 'invalid' })
      const { key, device } = parsed.data
      const session = (key.length === 6 ? codes : tokens).get(key)
      if (members.has(peer.id)) return reply({ ok: false, error: 'busy' })
      if (!session || Date.now() >= session.invite.expires)
        return reply({ ok: false, error: 'missing' })
      if (session.guest) return reply({ ok: false, error: 'busy' })
      const id = token()
      session.guest = { peer, device, id }
      members.set(peer.id, session)
      reply({ ok: true, value: undefined })
      session.host.emit('request', { id, device })
    })

    peer.on('decide', (input, reply) => {
      if (typeof reply !== 'function') return
      if (!allow(`decide:${ip}`, 40))
        return reply({ ok: false, error: 'limited' })
      const parsed = decideSchema.safeParse(input)
      if (!parsed.success) return reply({ ok: false, error: 'invalid' })
      const session = members.get(peer.id)
      const guest = session?.guest
      if (
        !session ||
        session.host !== peer ||
        session.active ||
        !guest ||
        guest.id !== parsed.data.id
      ) {
        return reply({ ok: false, error: 'missing' })
      }
      if (Date.now() >= session.invite.expires) {
        end(session, 'expired')
        return reply({ ok: false, error: 'expired' })
      }
      reply({ ok: true, value: undefined })
      if (!parsed.data.accept) {
        members.delete(guest.peer.id)
        session.guest = undefined
        guest.peer.emit('ended', 'declined')
        return
      }
      session.active = true
      invalidate(session)
      guest.peer.emit('paired', {
        id: guest.id,
        peer: session.device,
        initiator: false,
        rtc: config.rtc(guest.peer.id),
      })
      peer.emit('paired', {
        id: guest.id,
        peer: guest.device,
        initiator: true,
        rtc: config.rtc(peer.id),
      })
    })

    peer.on('signal', (input) => {
      const session = members.get(peer.id)
      if (
        !session?.active ||
        !session.guest ||
        !allow(`signal:${peer.id}`, 180)
      )
        return
      const parsed = envelopeSchema.safeParse(input)
      if (!parsed.success || session.guest.id !== parsed.data.id) return
      const isHost = session.host === peer
      if (
        parsed.data.signal.kind === 'description' &&
        parsed.data.signal.data.type !== (isHost ? 'offer' : 'answer')
      )
        return
      const other = isHost ? session.guest.peer : session.host
      other.emit('signal', parsed.data)
    })

    function leave() {
      const session = members.get(peer.id)
      if (!session) return
      if (!session.active && session.host !== peer && session.guest) {
        session.host.emit('withdrawn', session.guest.id)
        session.guest = undefined
        members.delete(peer.id)
        return
      }
      end(session, 'disconnected', peer)
    }
    peer.on('leave', leave)
    peer.on('disconnect', leave)
  })
}
