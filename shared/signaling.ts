import { z } from 'zod'

export const deviceSchema = z.object({
  name: z.string().trim().min(1).max(60),
  os: z.string().max(24),
  browser: z.string().max(24),
  kind: z.enum(['desktop', 'phone', 'tablet', 'unknown']),
})
export type Device = z.infer<typeof deviceSchema>

export const signalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('description'),
    data: z.object({
      type: z.enum(['offer', 'answer']),
      sdp: z.string().min(1).max(48000),
    }),
  }),
  z.object({
    kind: z.literal('candidate'),
    data: z.object({
      candidate: z.string().max(2048),
      sdpMid: z.string().max(64).nullable().optional(),
      sdpMLineIndex: z.number().int().min(0).max(8).nullable().optional(),
      usernameFragment: z.string().max(128).nullable().optional(),
    }),
  }),
])
export type Signal = z.infer<typeof signalSchema>
export type Invite = { code: string; token: string; expires: number }
export type Problem =
  | 'invalid'
  | 'missing'
  | 'busy'
  | 'limited'
  | 'expired'
  | 'declined'
  | 'disconnected'
export type Reply<T = undefined> =
  { ok: true; value: T } | { ok: false; error: Problem }
export type Pair = {
  id: string
  peer: Device
  initiator: boolean
  rtc: RTCConfiguration
}

export interface FromClient {
  host: (device: Device, reply: (result: Reply<Invite>) => void) => void
  join: (
    request: { key: string; device: Device },
    reply: (result: Reply) => void,
  ) => void
  decide: (
    request: { id: string; accept: boolean },
    reply: (result: Reply) => void,
  ) => void
  signal: (request: { id: string; signal: Signal }) => void
  leave: () => void
}

export interface FromServer {
  request: (request: { id: string; device: Device }) => void
  withdrawn: (id: string) => void
  paired: (pair: Pair) => void
  signal: (request: { id: string; signal: Signal }) => void
  ended: (reason: Problem) => void
}
