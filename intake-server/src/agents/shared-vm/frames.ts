// Length-prefixed, sequential messages. Reject the declared length before allocating a frame.
import type { Duplex } from 'node:stream'

// An authorized 8 MiB image expands to 10.7 MiB in base64, plus MCP metadata.
export const evidenceReplyLimit = 12 * 1024 * 1024
// INTAKE_VM_EVIDENCE_IMAGE=original sends whole photos of any size, so their replies have no limit.
const unlimited = Number.POSITIVE_INFINITY
// The guest isn't told the image mode, so it reads whatever evidence reply the coordinator sends.
export const guestEvidenceReplyLimit = unlimited
const limit = 4 * 1024 * 1024
/** The largest ordinary frame either side reads. */
export const frameLimit = limit

/** The largest evidence reply the coordinator reads from its tools and sends to the guest. */
export function coordinatorEvidenceReplyLimit(evidenceImage: 'original' | 'preview') {
  if (evidenceImage === 'original') {
    // TODO(#444): the 20 MiB upload limit is the only bound; nothing here caps guest memory.
    return unlimited
  }
  return evidenceReplyLimit
}

export const protocol = 'bench-vm-turn/1'
// TODO(#442): frame errors are plain Errors with no failure code, so a diagnostic can't name the limit.
export class Frames {
  private readonly chunks: AsyncIterator<Buffer>
  private remainder: Buffer = Buffer.alloc(0)

  constructor(private readonly socket: Duplex) {
    this.chunks = socket[Symbol.asyncIterator]()
  }

  /** `beforeCopy` runs before each chunk is copied, so a caller can pace the copying. */
  private async bytes(size: number, beforeCopy?: () => Promise<void>) {
    const result = Buffer.allocUnsafe(size)
    let offset = 0
    while (offset < size) {
      if (!this.remainder.length) {
        const next = await this.chunks.next()
        if (next.done) {
          throw new Error('runner_disconnected')
        }
        await beforeCopy?.()
        // A view, not a copy: bytes past this frame, such as a trailer's, are copied only when
        // their own read takes them.
        this.remainder = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
      } else {
        await beforeCopy?.()
      }
      const count = Math.min(size - offset, this.remainder.length)
      this.remainder.copy(result, offset, 0, count)
      this.remainder = this.remainder.subarray(count)
      offset += count
    }
    return result
  }

  /** One frame's bytes, unparsed, for a caller that parses them when it chooses. */
  async readBytes(maxBytes = limit, beforeCopy?: () => Promise<void>): Promise<Buffer> {
    const size = (await this.bytes(4, beforeCopy)).readUInt32BE()
    if (size === 0 || size > maxBytes) {
      throw new Error('invalid_runner_frame')
    }
    return this.bytes(size, beforeCopy)
  }

  async read(maxBytes = limit): Promise<Record<string, unknown>> {
    return parseFrame(await this.readBytes(maxBytes))
  }

  async send(value: Record<string, unknown>, maxBytes = limit) {
    await this.sendBytes(Buffer.from(JSON.stringify(value)), maxBytes)
  }

  /** Sends a frame already serialized, so a caller that checked these bytes sends them. */
  async sendBytes(data: Buffer, maxBytes = limit) {
    if (data.length > maxBytes) {
      throw new Error('runner_frame_limit')
    }
    const header = Buffer.allocUnsafe(4)
    header.writeUInt32BE(data.length)
    await new Promise<void>((resolve, reject) =>
      this.socket.write(Buffer.concat([header, data]), (error) =>
        error ? reject(error) : resolve(),
      ),
    )
  }
}

/** A frame's bytes as the object they must hold. */
export function parseFrame(bytes: Buffer): Record<string, unknown> {
  const value = JSON.parse(bytes.toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_runner_frame')
  }
  return value
}

export async function readBounded(stream: AsyncIterable<Uint8Array>, maxBytes = limit / 2) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > maxBytes) {
      throw new Error('runner_frame_limit')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
