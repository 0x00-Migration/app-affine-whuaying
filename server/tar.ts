// A small streaming tar reader: enough of ustar + pax + GNU long names to unpack the
// runtime archives that ship in runtime/ (written by scripts/build-runtime.sh).
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

type Sink = { write(chunk: Uint8Array): number | Promise<number>; end(): void | Promise<void> }

const BLOCK = 512

function cstr(bytes: Uint8Array, start: number, length: number): string {
  let end = start
  const limit = start + length
  while (end < limit && bytes[end] !== 0) end++
  return new TextDecoder().decode(bytes.subarray(start, end))
}

function octal(bytes: Uint8Array, start: number, length: number): number {
  const text = cstr(bytes, start, length).trim()
  if (!text) return 0
  const value = Number.parseInt(text, 8)
  return Number.isFinite(value) ? value : 0
}

/** Feed `chunk` into a queue that can hand out exact byte counts. */
class Buffer {
  #chunks: Uint8Array[] = []
  #size = 0
  push(chunk: Uint8Array) {
    if (chunk.length === 0) return
    this.#chunks.push(chunk)
    this.#size += chunk.length
  }
  get size() {
    return this.#size
  }
  async take(count: number): Promise<Uint8Array> {
    if (this.#size < count) throw new Error(`tar: wanted ${count} bytes, had ${this.#size}`)
    const out = new Uint8Array(count)
    let filled = 0
    while (filled < count) {
      const head = this.#chunks[0]
      const need = count - filled
      if (head.length <= need) {
        out.set(head, filled)
        filled += head.length
        this.#chunks.shift()
      } else {
        out.set(head.subarray(0, need), filled)
        this.#chunks[0] = head.subarray(need)
        filled += need
      }
    }
    this.#size -= count
    return out
  }
  async skip(count: number) {
    let left = count
    while (left > 0) {
      const step = Math.min(left, 1 << 20)
      await this.take(step)
      left -= step
    }
  }
}

export type ExtractProgress = (done: number, total: number) => void

/**
 * Concatenate `parts`, gunzip the stream and unpack the tar into `destDir`.
 * Returns the number of files written.
 */
export async function untarGz(parts: string[], destDir: string, onProgress?: ExtractProgress): Promise<number> {
  const total = parts.reduce((sum, part) => sum + Bun.file(part).size, 0)
  let read = 0

  async function* rawParts() {
    for (const part of parts) {
      const stream = Bun.file(part).stream()
      for await (const chunk of stream) {
        read += chunk.length
        onProgress?.(read, total)
        yield chunk
      }
    }
  }

  const generator = rawParts()
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await generator.next()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
  })
  const gunzip = new DecompressionStream('gzip')
  const stream = source.pipeThrough(gunzip).getReader()

  const buffer = new Buffer()
  let files = 0
  let longName: string | null = null
  let paxPath: string | null = null
  let paxLink: string | null = null
  let eof = false

  async function refill(min: number) {
    while (buffer.size < min) {
      const { done, value } = await stream.read()
      if (done) {
        eof = true
        return false
      }
      buffer.push(value as Uint8Array)
    }
    return true
  }

  async function skipBytes(count: number) {
    let left = count
    while (left > 0) {
      const step = Math.min(left, 1 << 20)
      await refill(step)
      await buffer.take(step)
      left -= step
    }
  }

  while (true) {
    if (!(await refill(BLOCK))) break
    const header = await buffer.take(BLOCK)
    // A block of zeros marks the end of the archive.
    if (header.every((byte) => byte === 0)) break

    let name = cstr(header, 0, 100)
    const prefix = cstr(header, 345, 155)
    if (prefix) name = `${prefix}/${name}`
    const mode = octal(header, 100, 8)
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 48)
    const padding = (BLOCK - (size % BLOCK)) % BLOCK

    if (type === 'x' || type === 'g') {
      await refill(size)
      const data = await buffer.take(size)
      await skipBytes(padding)
      const text = new TextDecoder().decode(data)
      for (const record of text.split('\n')) {
        const path = /^\d+ path=(.*)$/.exec(record)
        if (path) paxPath = path[1]
        const link = /^\d+ linkpath=(.*)$/.exec(record)
        if (link) paxLink = link[1]
      }
      continue
    }
    if (type === 'L') {
      await refill(size)
      const data = await buffer.take(size)
      await skipBytes(padding)
      longName = cstr(data, 0, data.length)
      continue
    }
    if (type === 'K') {
      await skipBytes(size + padding)
      continue
    }

    const path = paxPath ?? longName ?? name
    paxPath = null
    longName = null
    const target = join(destDir, path)
    if (!path || path === './') {
      await skipBytes(size + padding)
      continue
    }

    if (type === '5' || path.endsWith('/')) {
      mkdirSync(target, { recursive: true, mode: mode || 0o755 })
      continue
    }
    if (type === '1' || type === '2') {
      // Hard links (the image shares big engines between node_modules paths) and the relative
      // symlinks under node_modules/.bin: reproduce both, hard links as copies so the archive
      // stays self-contained.
      const link = paxLink ?? cstr(header, 157, 100)
      paxLink = null
      if (link) {
        mkdirSync(dirname(target), { recursive: true })
        if (type === '2') {
          // A symlink's target is relative to the link's own directory (libpq.so.5 -> libpq.so.5.16) and may be
          // unpacked later, so create it as recorded instead of checking it against the archive root.
          rmSync(target, { force: true })
          symlinkSync(link, target)
        } else {
          const source = join(destDir, link)
          if (existsSync(source)) copyFileSync(source, target)
        }
      }
      await skipBytes(size + padding)
      continue
    }
    if (type !== '0' && type !== '7' && type !== '') {
      // Devices, fifos: not used by our archives.
      await skipBytes(size + padding)
      continue
    }

    mkdirSync(dirname(target), { recursive: true })
    const handle = Bun.file(target).writer({ highWaterMark: 1 << 20 })
    let left = size
    while (left > 0) {
      const step = Math.min(left, 1 << 20)
      await refill(step)
      const piece = await buffer.take(step)
      handle.write(piece)
      left -= step
    }
    await handle.end()
    if (padding) await skipBytes(padding)
    if (mode & 0o111) chmodSync(target, mode & 0o777)
    files += 1
  }

  await stream.cancel().catch(() => {})
  if (!eof && files === 0) throw new Error('tar: nothing was unpacked')
  return files
}
