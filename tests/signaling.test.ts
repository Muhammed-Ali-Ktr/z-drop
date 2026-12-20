import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { io as client, type Socket } from 'socket.io-client'
import { configuration } from '../server/src/config.js'
import { createApp } from '../server/src/index.js'
import type { Device, FromClient, FromServer } from '../shared/signaling.js'

const origin = 'http://localhost:5173'

test('Render serves the custom and platform origins while a VPS keeps its loopback listener', () => {
  const publicOrigin = 'https://app.z-drop.ziftstudio.site'
  const production = {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: publicOrigin,
    PUBLIC_ORIGIN: publicOrigin,
    TRUST_PROXY: '1',
  }
  const vps = configuration(production)
  assert.equal(vps.bindHost, '127.0.0.1')
  assert.deepEqual(vps.origins, [publicOrigin])
  const render = configuration({
    ...production,
    RENDER: 'true',
    RENDER_EXTERNAL_URL: 'https://z-drop-example.onrender.com',
    PORT: '10000',
  })
  assert.equal(render.bindHost, '0.0.0.0')
  assert.equal(render.port, 10000)
  assert.equal(render.publicOrigin, publicOrigin)
  assert.deepEqual(render.origins, [
    publicOrigin,
    'https://z-drop-example.onrender.com',
  ])
})
const device: Device = {
  name: 'Test device',
  kind: 'desktop',
  os: 'Test OS',
  browser: 'Test browser',
}
type Client = Socket<FromServer, FromClient>
type SocketEvents = FromServer & {
  connect: () => void
  connect_error: (error: Error) => void
}

function socketEvent<K extends keyof SocketEvents>(peer: Client, event: K) {
  return new Promise<Parameters<SocketEvents[K]>>((resolve) => {
    // Socket.IO models reserved and user events with separate conditional types.
    const emitter = peer as unknown as {
      once(
        event: K,
        callback: (...args: Parameters<SocketEvents[K]>) => void,
      ): void
    }
    emitter.once(event, (...args) => resolve(args))
  })
}

async function harness(ttl = 300) {
  const { server, io } = createApp({
    CLIENT_ORIGIN: origin,
    SESSION_TTL: String(ttl),
    STUN_SERVERS: '',
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const sockets: Client[] = []
  function socket(headerOrigin = origin) {
    const peer: Client = client(url, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: headerOrigin },
    })
    sockets.push(peer)
    return peer
  }
  async function connect() {
    const peer = socket()
    await socketEvent(peer, 'connect')
    return peer
  }
  return {
    socket,
    connect,
    url,
    async close() {
      for (const peer of sockets) peer.disconnect()
      await io.close()
    },
  }
}

test(
  'invites require host approval, bind signaling to the approved pair, and are single use',
  { timeout: 6000 },
  async () => {
    const app = await harness()
    try {
      const [host, guest, outsider] = await Promise.all([
        app.connect(),
        app.connect(),
        app.connect(),
      ])
      const invite = await host.timeout(1000).emitWithAck('host', device)
      assert(invite.ok)
      assert.match(invite.value.code, /^\d{6}$/)
      assert.match(invite.value.token, /^[\w-]{32}$/)
      const request = socketEvent(host, 'request')
      assert(
        (
          await guest
            .timeout(1000)
            .emitWithAck('join', { key: invite.value.token, device })
        ).ok,
      )
      const [{ id }] = await request
      const signal = {
        id,
        signal: {
          kind: 'candidate' as const,
          data: { candidate: 'candidate-test' },
        },
      }
      const unauthorized = await guest
        .timeout(1000)
        .emitWithAck('decide', { id, accept: true })
      assert.deepEqual(unauthorized, { ok: false, error: 'missing' })
      const received: unknown[] = []
      host.on('signal', (value) => received.push(value))
      guest.emit('signal', signal)
      // This acknowledged call also flushes the guest's earlier signal on the server.
      await guest.timeout(1000).emitWithAck('decide', { id, accept: true })
      assert.deepEqual(received, [])
      const paired = Promise.all([
        socketEvent(host, 'paired'),
        socketEvent(guest, 'paired'),
      ])
      assert(
        (await host.timeout(1000).emitWithAck('decide', { id, accept: true }))
          .ok,
      )
      const [[sender], [receiver]] = await paired
      assert.equal(sender.initiator, true)
      assert.equal(receiver.initiator, false)
      assert.deepEqual(
        await outsider
          .timeout(1000)
          .emitWithAck('join', { key: invite.value.code, device }),
        { ok: false, error: 'missing' },
      )
      outsider.emit('signal', signal)
      await outsider.timeout(1000).emitWithAck('decide', { id, accept: true })
      assert.deepEqual(received, [])
      const relayed = socketEvent(host, 'signal')
      guest.emit('signal', signal)
      assert.deepEqual(await relayed, [signal])
      const ended = socketEvent(host, 'ended')
      guest.disconnect()
      assert.deepEqual(await ended, ['disconnected'])
    } finally {
      await app.close()
    }
  },
)

test(
  'declining frees the slot, and expired invitations cannot be reused',
  { timeout: 6000 },
  async () => {
    const app = await harness(1)
    try {
      const [host, guest] = await Promise.all([app.connect(), app.connect()])
      const invite = await host.timeout(1000).emitWithAck('host', device)
      assert(invite.ok)
      const request = socketEvent(host, 'request')
      assert(
        (
          await guest
            .timeout(1000)
            .emitWithAck('join', { key: invite.value.code, device })
        ).ok,
      )
      const [{ id }] = await request
      const declined = socketEvent(guest, 'ended')
      assert(
        (await host.timeout(1000).emitWithAck('decide', { id, accept: false }))
          .ok,
      )
      assert.deepEqual(await declined, ['declined'])
      const expired = socketEvent(host, 'ended')
      assert.deepEqual(await expired, ['expired'])
      assert.deepEqual(
        await guest
          .timeout(1000)
          .emitWithAck('join', { key: invite.value.token, device }),
        { ok: false, error: 'missing' },
      )
    } finally {
      await app.close()
    }
  },
)

test(
  'checks WebSocket origin and limits pairing attempts',
  { timeout: 6000 },
  async () => {
    const app = await harness()
    try {
      const health = await fetch(app.url + '/api/health')
      assert.equal(health.status, 200)
      assert.deepEqual(await health.json(), { status: 'ok' })
      const foreign = app.socket('https://example.org')
      assert(await socketEvent(foreign, 'connect_error'))
      const guest = await app.connect()
      for (let attempt = 0; attempt < 12; attempt++) {
        assert.deepEqual(
          await guest
            .timeout(1000)
            .emitWithAck('join', { key: '000000', device }),
          { ok: false, error: 'missing' },
        )
      }
      assert.deepEqual(
        await guest
          .timeout(1000)
          .emitWithAck('join', { key: '000000', device }),
        { ok: false, error: 'limited' },
      )
    } finally {
      await app.close()
    }
  },
)

test('TURN shares only time-limited credentials and supports relay-only testing', () => {
  const config = configuration({
    STUN_SERVERS: 'stun:stun.example.org',
    TURN_SERVER_URL:
      'turn:turn.example.org?transport=udp,turns:turn.example.org:443?transport=tcp',
    TURN_SHARED_SECRET: 'test-secret',
    ICE_TRANSPORT_POLICY: 'relay',
  })
  const rtc = config.rtc('client-id')
  assert.equal(rtc.iceTransportPolicy, 'relay')
  const turn = rtc.iceServers?.[1]
  assert(turn?.username && turn.credential)
  assert.match(turn.username, /^\d+:client-id$/)
  assert.equal(
    turn.credential,
    createHmac('sha1', 'test-secret').update(turn.username).digest('base64'),
  )
  assert(!JSON.stringify(rtc).includes('test-secret'))
})
