import { createSHA256, type IHasher } from 'hash-wasm'
import { z } from 'zod'
import { openSink, type Download, type Sink } from './receive'

const chunk = 32 * 1024
const windowSize = 1024 * 1024
const ackStep = 256 * 1024
const id = z.string().uuid()
const size = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const name = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]+$/)
export const safeName = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim()
    .slice(0, 255) || 'file'
const fault = z.enum([
  'cancelled',
  'declined',
  'busy',
  'storage',
  'integrity',
  'interrupted',
  'timeout',
])
export type Fault = z.infer<typeof fault>
const protocol = z.discriminatedUnion('type', [
  z.object({ type: z.literal('offer'), id, name, size }),
  z.object({ type: z.literal('accept'), id }),
  z.object({ type: z.literal('ack'), id, bytes: size }),
  z.object({
    type: z.literal('finish'),
    id,
    hash: z.string().regex(/^[\da-f]{64}$/),
  }),
  z.object({ type: z.literal('complete'), id }),
  z.object({ type: z.literal('stop'), id, reason: fault }),
])
type Message = z.infer<typeof protocol>
export type Status =
  | 'queued'
  | 'offered'
  | 'preparing'
  | 'moving'
  | 'paused'
  | 'verifying'
  | 'complete'
  | 'failed'
export type Transfer = {
  id: string
  name: string
  size: number
  bytes: number
  rate: number
  direction: 'send' | 'receive'
  status: Status
  reason?: Fault
  url?: string
}
type Job = {
  row: Transfer
  hash?: IHasher
  sink?: Sink
  bytes: number
  acknowledged: number
  samplingAt: number
  samplingBytes: number
  done: AbortController
  timer?: ReturnType<typeof setTimeout>
}

export class TransferChannel {
  private active?: Job
  private stopped = false
  private pendingBytes = 0
  private pendingMessages = 0
  private input = Promise.resolve()
  private readonly wake = new EventTarget()

  constructor(
    private readonly channel: RTCDataChannel,
    private readonly track: (row: Transfer) => Transfer,
    private readonly download: (id: string, download: Download) => void,
  ) {
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = windowSize / 2
    channel.addEventListener('bufferedamountlow', () => this.notify())
    channel.addEventListener('close', () => this.close())
    channel.addEventListener('message', ({ data }) => {
      const bytes = data instanceof ArrayBuffer ? data.byteLength : 0
      if (
        ++this.pendingMessages > 256 ||
        (this.pendingBytes += bytes) > 2 * windowSize
      ) {
        this.close()
        channel.close()
        return
      }
      this.input = this.input.then(async () => {
        try {
          if (!this.stopped) await this.handle(data)
        } catch {
          if (this.active) this.fail(this.active, 'interrupted')
          channel.close()
        } finally {
          this.pendingMessages--
          this.pendingBytes -= bytes
        }
      })
    })
  }

  private notify() {
    this.wake.dispatchEvent(new Event('change'))
  }

  private message(message: Message) {
    if (this.channel.readyState === 'open')
      this.channel.send(JSON.stringify(message))
  }

  private job(row: Transfer) {
    const job: Job = {
      row,
      bytes: 0,
      acknowledged: 0,
      done: new AbortController(),
      samplingAt: performance.now(),
      samplingBytes: 0,
    }
    this.active = job
    return job
  }

  private arm(job: Job, delay: number) {
    clearTimeout(job.timer)
    job.timer = setTimeout(() => this.fail(job, 'timeout'), delay)
  }

  private progress(job: Job, bytes: number, force = false) {
    const now = performance.now()
    const elapsed = now - job.samplingAt
    if (!force && elapsed < 250 && bytes < job.row.size) return
    if (elapsed >= 250) {
      job.row.rate = ((bytes - job.samplingBytes) * 1000) / elapsed
      job.samplingAt = now
      job.samplingBytes = bytes
    }
    job.row.bytes = bytes
  }

  private finish(job: Job) {
    clearTimeout(job.timer)
    job.row.bytes = job.row.size
    job.row.status = 'complete'
    if (this.active === job) this.active = undefined
    this.notify()
  }

  private fail(job: Job, reason: Fault, tell = true) {
    if (this.active !== job) return
    clearTimeout(job.timer)
    this.active = undefined
    job.row.reason = reason
    job.row.status = 'failed'
    job.done.abort()
    void job.sink?.abort().catch(() => {})
    if (tell) {
      try {
        this.message({ type: 'stop', id: job.row.id, reason })
      } catch {
        this.channel.close()
      }
    }
    this.notify()
  }

  private async wait(job: Job, predicate: () => boolean) {
    while (!predicate()) {
      job.done.signal.throwIfAborted()
      await new Promise<void>((resolve) => {
        this.wake.addEventListener('change', () => resolve(), { once: true })
      })
    }
    job.done.signal.throwIfAborted()
  }

  async send(file: File, row: Transfer) {
    if (this.stopped || this.active || this.channel.readyState !== 'open') {
      row.status = 'failed'
      row.reason = this.active ? 'busy' : 'interrupted'
      return
    }
    const job = this.job(row)
    try {
      const hash = await createSHA256()
      job.done.signal.throwIfAborted()
      row.status = 'offered'
      this.message({
        type: 'offer',
        id: row.id,
        name: row.name,
        size: row.size,
      })
      this.arm(job, 180_000)
      await this.wait(job, () => row.status !== 'offered')
      while (job.bytes < file.size) {
        const next = Math.min(chunk, file.size - job.bytes)
        await this.wait(
          job,
          () =>
            row.status !== 'paused' &&
            job.bytes + next - job.acknowledged <= windowSize &&
            this.channel.bufferedAmount + next <= windowSize,
        )
        const buffer = await file
          .slice(job.bytes, job.bytes + next)
          .arrayBuffer()
        await this.wait(job, () => row.status !== 'paused')
        hash.update(new Uint8Array(buffer))
        this.channel.send(buffer)
        job.bytes += buffer.byteLength
      }
      await this.wait(job, () => row.status !== 'paused')
      row.status = 'verifying'
      this.message({ type: 'finish', id: row.id, hash: hash.digest() })
      await this.wait(job, () => row.status === 'complete')
    } catch {
      this.fail(job, 'interrupted')
    }
  }

  async accept(transferId: string, direct: boolean) {
    const job = this.active
    if (
      !job ||
      job.row.id !== transferId ||
      job.row.direction !== 'receive' ||
      job.row.status !== 'offered'
    )
      return
    job.row.status = 'preparing'
    try {
      const sink = await openSink(job.row.name, job.row.size, direct)
      if (this.active !== job) {
        await sink.abort()
        return
      }
      job.sink = sink
      job.hash = await createSHA256()
      job.done.signal.throwIfAborted()
      job.row.status = 'moving'
      clearTimeout(job.timer)
      job.samplingAt = performance.now()
      this.message({ type: 'accept', id: transferId })
    } catch (error) {
      if (
        error instanceof DOMException &&
        error.name === 'AbortError' &&
        this.active === job
      ) {
        job.row.status = 'offered'
        return
      }
      this.fail(job, 'storage')
    }
  }

  pause(transferId: string) {
    const job = this.active
    if (!job || job.row.id !== transferId || job.row.direction !== 'send')
      return
    if (job.row.status === 'moving') {
      job.row.status = 'paused'
      job.row.rate = 0
      clearTimeout(job.timer)
    } else if (job.row.status === 'paused') {
      job.row.status = 'moving'
      job.samplingAt = performance.now()
      job.samplingBytes = job.acknowledged
      this.arm(job, 90_000)
      this.notify()
    }
  }

  cancel(transferId: string, reason: Fault = 'cancelled') {
    if (this.active?.row.id === transferId) this.fail(this.active, reason)
  }

  close() {
    this.stopped = true
    if (this.active) this.fail(this.active, 'interrupted', false)
  }

  private async handle(data: unknown) {
    const job = this.active
    if (data instanceof ArrayBuffer) {
      if (!job || job.row.direction !== 'receive' || !job.sink || !job.hash)
        return
      if (
        !data.byteLength ||
        data.byteLength > chunk ||
        job.bytes + data.byteLength > job.row.size
      ) {
        return this.fail(job, 'integrity')
      }
      try {
        await job.sink.write(data)
      } catch {
        return this.fail(job, 'storage')
      }
      if (this.active !== job) return
      job.hash.update(new Uint8Array(data))
      job.bytes += data.byteLength
      this.progress(job, job.bytes)
      if (
        job.bytes - job.acknowledged >= ackStep ||
        job.bytes === job.row.size
      ) {
        job.acknowledged = job.bytes
        this.message({ type: 'ack', id: job.row.id, bytes: job.bytes })
      }
      return
    }
    if (typeof data !== 'string' || data.length > 2048) return
    let raw: unknown
    try {
      raw = JSON.parse(data)
    } catch {
      return
    }
    const parsed = protocol.safeParse(raw)
    if (!parsed.success) return
    const message = parsed.data
    if (message.type === 'offer') {
      if (job) {
        this.message({ type: 'stop', id: message.id, reason: 'busy' })
        return
      }
      const incoming = this.job(
        this.track({
          ...message,
          name: safeName(message.name),
          bytes: 0,
          rate: 0,
          direction: 'receive',
          status: 'offered',
        }),
      )
      this.arm(incoming, 180_000)
      return
    }
    if (!job || message.id !== job.row.id) return
    if (message.type === 'stop') return this.fail(job, message.reason, false)
    if (job.row.direction === 'send') {
      if (message.type === 'accept' && job.row.status === 'offered') {
        job.row.status = 'moving'
        job.samplingAt = performance.now()
        this.arm(job, 90_000)
      }
      if (
        message.type === 'ack' &&
        message.bytes > job.acknowledged &&
        message.bytes <= job.bytes
      ) {
        job.acknowledged = message.bytes
        if (job.row.status !== 'paused') {
          this.arm(job, 90_000)
          this.progress(job, message.bytes)
        }
      }
      if (
        message.type === 'complete' &&
        job.row.status === 'verifying' &&
        job.bytes === job.row.size &&
        job.acknowledged === job.row.size
      ) {
        this.finish(job)
      }
      this.notify()
    }
    if (
      message.type === 'finish' &&
      job.row.direction === 'receive' &&
      job.sink &&
      job.hash
    ) {
      if (job.bytes !== job.row.size || job.hash.digest() !== message.hash)
        return this.fail(job, 'integrity')
      job.row.status = 'verifying'
      try {
        const result = await job.sink.finish()
        if (this.active !== job) {
          result?.release()
          return
        }
        if (result) {
          this.download(job.row.id, result)
          job.row.url = result.url
        }
      } catch {
        return this.fail(job, 'storage')
      }
      this.finish(job)
      this.message({ type: 'complete', id: job.row.id })
    }
  }
}
