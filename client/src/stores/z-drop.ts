import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import { io, type Socket } from 'socket.io-client'
import type {
  Device,
  FromClient,
  FromServer,
  Invite,
  Pair,
  Problem,
} from '../../../shared/signaling'
import { PeerLink } from '../services/peer'
import { safeName, TransferChannel, type Transfer } from '../services/transfer'
import type { Download } from '../services/receive'

type Stage = 'idle' | 'invite' | 'pending' | 'connecting' | 'ready'
type Notice = Problem | 'rtc' | 'insecure' | 'offline' | 'queueLimit'

function detect(label: string): Device {
  const agent = navigator.userAgent
  const ios =
    /iPhone|iPad|iPod/.test(agent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const tablet =
    /iPad|Tablet/.test(agent) ||
    (ios && !/iPhone|iPod/.test(agent)) ||
    (/Android/.test(agent) && !/Mobile/.test(agent))
  const os = ios
    ? tablet
      ? 'iPadOS'
      : 'iOS'
    : /Android/.test(agent)
      ? 'Android'
      : /Windows/.test(agent)
        ? 'Windows'
        : /Macintosh/.test(agent)
          ? 'macOS'
          : /Linux/.test(agent)
            ? 'Linux'
            : ''
  const browser = /Edg/.test(agent)
    ? 'Edge'
    : /Firefox|FxiOS/.test(agent)
      ? 'Firefox'
      : /Chrome|CriOS/.test(agent)
        ? 'Chrome'
        : /Safari/.test(agent)
          ? 'Safari'
          : ''
  const kind = tablet
    ? 'tablet'
    : ios || /Mobile/.test(agent)
      ? 'phone'
      : os
        ? 'desktop'
        : 'unknown'
  return {
    name:
      label.trim().slice(0, 60) ||
      [os, browser].filter(Boolean).join(' · ') ||
      'z-drop',
    os,
    browser,
    kind,
  }
}

export const useZDrop = defineStore('z-drop', () => {
  const stage = ref<Stage>('idle')
  const notice = ref<Notice>()
  const invite = ref<Invite>()
  const incoming = ref<{ id: string; device: Device }>()
  const peer = ref<Device>()
  const route = ref<'direct' | 'relay'>()
  const nickname = ref(localStorage.getItem('droply-name') || '')
  const device = computed(() => detect(nickname.value))
  const online = ref(false)
  const pendingAction = ref(false)
  const queue = ref<{ id: string; file: File }[]>([])
  const transfers = reactive<Transfer[]>([])
  const sending = ref(false)
  const downloads = new Map<string, Download>()
  const supported =
    window.isSecureContext && typeof RTCPeerConnection !== 'undefined'
  let socket: Socket<FromServer, FromClient> | undefined
  let link: PeerLink | undefined
  let transfer: TransferChannel | undefined
  let pairId: string | undefined
  let generation = 0
  let queueId = 0

  const isBusy = computed(
    () =>
      sending.value ||
      transfers.some((row) => !['complete', 'failed'].includes(row.status)),
  )

  function reset(reason?: Notice, leave = false) {
    generation++
    if (leave && socket?.connected) socket.emit('leave')
    transfer?.close()
    transfer = undefined
    link?.close()
    link = undefined
    pairId = undefined
    stage.value = 'idle'
    invite.value = undefined
    incoming.value = undefined
    peer.value = undefined
    route.value = undefined
    notice.value = reason
    pendingAction.value = false
  }

  function track(row: Transfer) {
    const observed = reactive(row)
    transfers.unshift(observed)
    if (transfers.length > 100) {
      const last = transfers.pop()
      if (last) release(last.id)
    }
    return observed
  }

  function pair(info: Pair) {
    stage.value = 'connecting'
    invite.value = undefined
    incoming.value = undefined
    peer.value = info.peer
    pairId = info.id
    const accepts = () => pairId === info.id
    const disconnected = () => {
      if (accepts()) reset('rtc', true)
    }
    try {
      link = new PeerLink(
        info,
        (signal) => {
          if (accepts() && socket?.connected)
            socket.emit('signal', { id: info.id, signal })
        },
        (channel) => {
          if (transfer) {
            channel.close()
            return
          }
          transfer = new TransferChannel(channel, track, (id, result) =>
            downloads.set(id, result),
          )
          channel.addEventListener(
            'open',
            () => {
              if (!accepts()) return
              link?.ready()
              stage.value = 'ready'
              void link
                ?.route()
                .then((value) => {
                  if (accepts()) route.value = value
                })
                .catch(() => {})
            },
            { once: true },
          )
          channel.addEventListener('close', disconnected, { once: true })
          channel.addEventListener('error', disconnected, { once: true })
        },
        disconnected,
      )
    } catch {
      disconnected()
    }
  }

  function connect() {
    if (!supported || socket) return
    socket = io(import.meta.env.VITE_SOCKET_URL || undefined, {
      transports: ['websocket'],
      timeout: 7000,
    })
    socket.on('connect', () => {
      online.value = true
      if (notice.value === 'offline') notice.value = undefined
    })
    socket.on('connect_error', () => {
      online.value = false
      notice.value = 'offline'
    })
    socket.on('disconnect', () => {
      online.value = false
      reset('offline')
    })
    socket.on('request', (request) => {
      incoming.value = request
    })
    socket.on('withdrawn', (id) => {
      if (incoming.value?.id === id) incoming.value = undefined
    })
    socket.on('paired', pair)
    socket.on('signal', ({ id, signal }) => {
      if (id === pairId) link?.receive(signal)
    })
    socket.on('ended', (reason) => reset(reason))
  }

  async function start(action: 'host' | 'join', key = '') {
    if (!supported) {
      notice.value = 'insecure'
      return
    }
    if (!socket?.connected) {
      notice.value = 'offline'
      socket?.connect()
      return
    }
    if (pendingAction.value || stage.value !== 'idle') return
    notice.value = undefined
    pendingAction.value = true
    const current = generation
    try {
      if (action === 'host') {
        const result = await socket
          .timeout(7000)
          .emitWithAck('host', device.value)
        if (current !== generation) return
        if (result.ok) {
          invite.value = result.value
          stage.value = 'invite'
        } else notice.value = result.error
      } else {
        stage.value = 'pending'
        const result = await socket
          .timeout(7000)
          .emitWithAck('join', { key, device: device.value })
        if (current !== generation) return
        if (!result.ok) reset(result.error)
      }
    } catch {
      if (current === generation) reset('offline', true)
    } finally {
      if (current === generation) pendingAction.value = false
    }
  }

  async function decide(accept: boolean) {
    if (!socket?.connected || !incoming.value || pendingAction.value) return
    const id = incoming.value.id
    const current = generation
    pendingAction.value = true
    try {
      const result = await socket
        .timeout(7000)
        .emitWithAck('decide', { id, accept })
      if (current !== generation) return
      if (
        incoming.value?.id === id &&
        (result.ok || result.error === 'missing')
      )
        incoming.value = undefined
      if (!result.ok) notice.value = result.error
    } catch {
      if (current === generation) reset('offline', true)
    } finally {
      if (current === generation) pendingAction.value = false
    }
  }

  function add(files: FileList | File[]) {
    for (const file of files) {
      if (queue.value.length >= 50) {
        notice.value = 'queueLimit'
        break
      }
      queue.value.push({ id: String(++queueId), file })
    }
  }

  async function send() {
    const engine = transfer
    if (stage.value !== 'ready' || !engine || isBusy.value) return
    sending.value = true
    try {
      for (const item of [...queue.value]) {
        if (stage.value !== 'ready' || transfer !== engine) break
        const row = track({
          id: crypto.randomUUID(),
          name: safeName(item.file.name),
          size: item.file.size,
          direction: 'send',
          bytes: 0,
          rate: 0,
          status: 'queued',
        })
        await engine.send(item.file, row)
        if (row.status === 'complete') remove(item.id)
        else break
      }
    } finally {
      sending.value = false
    }
  }

  function remove(id: string) {
    queue.value = queue.value.filter((item) => item.id !== id)
  }
  function rename(value: string) {
    nickname.value = value.trim().slice(0, 60)
    localStorage.setItem('droply-name', nickname.value)
  }
  function release(id: string) {
    downloads.get(id)?.release()
    downloads.delete(id)
    const row = transfers.find((item) => item.id === id)
    if (row) row.url = undefined
  }
  function clear() {
    for (const id of downloads.keys()) release(id)
    transfers.splice(
      0,
      transfers.length,
      ...transfers.filter(
        (row) => !['complete', 'failed'].includes(row.status),
      ),
    )
  }

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return
    reset(undefined, true)
    socket?.disconnect()
    for (const id of downloads.keys()) release(id)
  })

  return {
    stage,
    notice,
    invite,
    incoming,
    peer,
    route,
    nickname,
    device,
    online,
    supported,
    pendingAction,
    queue,
    transfers,
    isBusy,
    sending,
    connect,
    start,
    decide,
    add,
    send,
    remove,
    rename,
    clear,
    leave: () => reset(undefined, true),
    accept: (id: string, direct: boolean) => transfer?.accept(id, direct),
    decline: (id: string) => transfer?.cancel(id, 'declined'),
    cancel: (id: string) => transfer?.cancel(id),
    pause: (id: string) => transfer?.pause(id),
  }
})
