const memoryLimit = 32 * 1024 * 1024
export const directSave =
  typeof (window as SaveWindow).showSaveFilePicker === 'function'
type SaveWindow = Window & {
  showSaveFilePicker?(options: {
    suggestedName: string
  }): Promise<FileSystemFileHandle>
}
export type Download = { url: string; release: () => void }
export type Sink = {
  write(bytes: ArrayBuffer): Promise<void>
  finish(): Promise<Download | undefined>
  abort(): Promise<void>
}

let reserved = 0
const key = 'droply-receive'

export async function openSink(
  name: string,
  size: number,
  direct: boolean,
): Promise<Sink> {
  if (direct) {
    const handle = await (window as SaveWindow).showSaveFilePicker?.({
      suggestedName: name,
    })
    if (!handle) throw new Error('storage')
    const stream = await handle.createWritable()
    return {
      write: (bytes) => stream.write(bytes),
      finish: async () => {
        await stream.close()
        return undefined
      },
      abort: () => stream.abort(),
    }
  }

  if (size <= memoryLimit - reserved) {
    const pieces: ArrayBuffer[] = []
    reserved += size
    let released = false
    function release() {
      if (released) return
      released = true
      reserved -= size
      pieces.length = 0
    }
    return {
      write: async (bytes) => {
        pieces.push(bytes)
      },
      async finish() {
        const url = URL.createObjectURL(
          new Blob(pieces, { type: 'application/octet-stream' }),
        )
        pieces.length = 0
        return {
          url,
          release: () => {
            URL.revokeObjectURL(url)
            release()
          },
        }
      },
      abort: async () => {
        release()
      },
    }
  }

  const root = await navigator.storage?.getDirectory?.()
  if (!root) throw new Error('storage')
  const estimate = await navigator.storage.estimate()
  if (
    estimate.quota !== undefined &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < size
  ) {
    throw new Error('storage')
  }
  const folder = await root.getDirectoryHandle(key, { create: true })
  const id = `${Date.now()}-${crypto.randomUUID()}`
  const remove = () => folder.removeEntry(id).catch(() => {})
  try {
    const handle = await folder.getFileHandle(id, { create: true })
    const stream = await handle.createWritable()
    return {
      write: (bytes) => stream.write(bytes),
      async finish() {
        await stream.close()
        const url = URL.createObjectURL(await handle.getFile())
        return {
          url,
          release: () => {
            URL.revokeObjectURL(url)
            void remove()
          },
        }
      },
      async abort() {
        await stream.abort().catch(() => {})
        await remove()
      },
    }
  } catch (error) {
    await remove()
    throw error
  }
}

export async function clearStaleDownloads() {
  try {
    const root = await navigator.storage.getDirectory()
    const folder = (await root.getDirectoryHandle(
      key,
    )) as FileSystemDirectoryHandle & {
      keys(): AsyncIterableIterator<string>
    }
    for await (const name of folder.keys()) {
      const created = Number(name.split('-')[0])
      if (
        /^\d+-[\da-f-]+$/i.test(name) &&
        Date.now() - created > 48 * 60 * 60 * 1000
      ) {
        await folder.removeEntry(name).catch(() => {})
      }
    }
  } catch {
    // Private storage may be unavailable, or there may be no previous files.
  }
}
