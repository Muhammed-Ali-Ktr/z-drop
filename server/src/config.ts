import { createHmac } from 'node:crypto'

const list = (value: string) =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
const seconds = (value: string | undefined, fallback: number) => {
  const parsed = Number(value ?? fallback)
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new Error('Invalid TTL')
  return parsed
}

export function configuration(env = process.env) {
  const production = env.NODE_ENV === 'production'
  const onRender = env.RENDER === 'true'
  const port = Number(env.PORT || 3001)
  const trustProxy = env.TRUST_PROXY === '1'
  const origins = list(
    env.CLIENT_ORIGIN ||
      'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3001,http://127.0.0.1:3001',
  )
  if (
    onRender &&
    env.RENDER_EXTERNAL_URL &&
    !origins.includes(env.RENDER_EXTERNAL_URL)
  ) {
    origins.push(env.RENDER_EXTERNAL_URL)
  }
  for (const origin of origins) {
    if (
      new URL(origin).origin !== origin ||
      (production && !origin.startsWith('https://'))
    ) {
      throw new Error(
        'CLIENT_ORIGIN must contain full, canonical origins (HTTPS in production)',
      )
    }
  }
  if (production && !trustProxy)
    throw new Error('Production requires a trusted TLS reverse proxy')
  const publicOrigin = env.PUBLIC_ORIGIN || (production ? origins[0] : '')
  if (publicOrigin && !origins.includes(publicOrigin))
    throw new Error('PUBLIC_ORIGIN must be in CLIENT_ORIGIN')
  const stun = list(env.STUN_SERVERS ?? 'stun:stun.l.google.com:19302')
  const turn = list(env.TURN_SERVER_URL ?? '')
  const secret = env.TURN_SHARED_SECRET
  const relayOnly = env.ICE_TRANSPORT_POLICY === 'relay'
  if (turn.length && !secret)
    throw new Error('TURN_SHARED_SECRET is required with TURN_SERVER_URL')
  if (relayOnly && !turn.length)
    throw new Error('Relay-only ICE requires a TURN server')
  const turnTtl = seconds(env.TURN_TTL, 43200)

  return {
    production,
    port,
    bindHost: onRender ? '0.0.0.0' : production ? '127.0.0.1' : undefined,
    trustProxy,
    origins,
    publicOrigin,
    ttl: seconds(env.SESSION_TTL, 300) * 1000,
    rtc(id: string): RTCConfiguration {
      const iceServers: RTCIceServer[] = stun.length ? [{ urls: stun }] : []
      if (turn.length && secret) {
        const username = `${Math.floor(Date.now() / 1000) + turnTtl}:${id}`
        const credential = createHmac('sha1', secret)
          .update(username)
          .digest('base64')
        iceServers.push({ urls: turn, username, credential })
      }
      return { iceServers, iceTransportPolicy: relayOnly ? 'relay' : 'all' }
    },
  }
}
