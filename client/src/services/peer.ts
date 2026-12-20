import type { Pair, Signal } from '../../../shared/signaling'

export class PeerLink {
  private readonly connection: RTCPeerConnection
  private candidates: RTCIceCandidateInit[] = []
  private closed = false
  private timer?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private input = Promise.resolve()

  constructor(
    pair: Pair,
    private readonly signal: (signal: Signal) => void,
    channel: (channel: RTCDataChannel) => void,
    private readonly failed: () => void,
  ) {
    this.connection = new RTCPeerConnection(pair.rtc)
    this.connection.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        signal({
          kind: 'candidate',
          data: { ...candidate.toJSON(), candidate: candidate.candidate },
        })
      }
    }
    this.connection.ondatachannel = ({ channel: incoming }) => {
      if (!pair.initiator && incoming.label === 'droply-v1' && incoming.ordered)
        channel(incoming)
      else incoming.close()
    }
    this.connection.onconnectionstatechange = () => {
      clearTimeout(this.timer)
      if (this.connection.connectionState === 'failed') this.failed()
      if (this.connection.connectionState === 'disconnected')
        this.timer = setTimeout(this.failed, 12_000)
    }
    this.timeout = setTimeout(this.failed, 35_000)
    if (pair.initiator) {
      channel(this.connection.createDataChannel('droply-v1', { ordered: true }))
      void this.describe('offer').catch(() => {
        if (!this.closed) this.failed()
      })
    }
  }

  ready() {
    clearTimeout(this.timeout)
  }

  private async describe(type: 'offer' | 'answer') {
    const description =
      type === 'offer'
        ? await this.connection.createOffer()
        : await this.connection.createAnswer()
    await this.connection.setLocalDescription(description)
    if (!this.closed && description.sdp)
      this.signal({ kind: 'description', data: { type, sdp: description.sdp } })
  }

  receive(signal: Signal) {
    this.input = this.input
      .then(async () => {
        if (this.closed) return
        if (signal.kind === 'candidate') {
          if (!this.connection.remoteDescription)
            this.candidates.push(signal.data)
          else await this.connection.addIceCandidate(signal.data)
          return
        }
        await this.connection.setRemoteDescription(signal.data)
        for (const candidate of this.candidates)
          await this.connection.addIceCandidate(candidate)
        this.candidates = []
        if (signal.data.type === 'offer') await this.describe('answer')
      })
      .catch(() => {
        if (!this.closed) this.failed()
      })
  }

  async route() {
    const stats = await this.connection.getStats()
    for (const entry of stats.values()) {
      if (entry.type !== 'transport' || !entry.selectedCandidatePairId) continue
      const pair = stats.get(entry.selectedCandidatePairId)
      if (!pair) continue
      const local = stats.get(pair.localCandidateId)?.candidateType
      const remote = stats.get(pair.remoteCandidateId)?.candidateType
      if (local && remote)
        return local === 'relay' || remote === 'relay' ? 'relay' : 'direct'
    }
    return undefined
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.timeout)
    this.connection.close()
  }
}
