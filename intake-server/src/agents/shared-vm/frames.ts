// Length-prefixed, sequential messages. Reject the declared length before allocating a frame.
import type { Duplex } from 'node:stream'
import { IntakeError } from '#/errors/intake-error.ts'

// An authorized 8 MiB image expands to 10.7 MiB in base64, plus MCP metadata.
export const evidenceReplyLimit = 12 * 1024 * 1024
// INTAKE_VM_EVIDENCE_IMAGE=original lifts the limit on the evidence replies the coordinator reads.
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

/**
 * How a frame or its connection failed: a frame or bounded body over its limit, bytes that aren't
 * a frame, a peer gone part-way through a frame, and a peer gone between frames.
 */
export type FrameFault =
  'runner_frame_limit' | 'invalid_runner_frame' | 'runner_frame_truncated' | 'runner_disconnected'

/**
 * A failed frame, named by a fixed code. A frame over its limit also carries the limit and the
 * size, for a body the size read when it was refused. No byte of the frame is ever kept.
 */
export class RunnerFrameError extends IntakeError {
  constructor(
    readonly code: FrameFault,
    options?: ErrorOptions & { size?: { limitBytes: number; sizeBytes: number } },
  ) {
    const size = options?.size
    super(code, {
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
      ...(size ? { context: { limit_bytes: size.limitBytes, size_bytes: size.sizeBytes } } : {}),
    })
  }

  /** The peer went away, rather than one side refusing what the other sent. */
  get connectionLost() {
    return this.code === 'runner_disconnected' || this.code === 'runner_frame_truncated'
  }
}

export class Frames {
  /** The socket's error, kept from when it happened until a read reports it. */
  private failure: Error | undefined

  constructor(private readonly socket: Duplex) {
    // Kept for the socket's whole life, between reads too: an error with no listener would end
    // the process. The next read reports it.
    socket.on('error', (error: Error) => {
      this.failure ??= error
    })
  }

  /**
   * Exactly `size` bytes, taken from the socket's buffer no more than are needed, so bytes past
   * this frame, such as a trailer's, stay unread there until their own read. `beforeCopy` runs
   * before each piece is taken, so a caller can pace the copying. `begun` says the frame's header
   * was already read, so a peer that goes now cut the frame.
   */
  private async bytes(size: number, begun: boolean, beforeCopy?: () => Promise<void>) {
    const result = Buffer.allocUnsafe(size)
    let offset = 0
    while (offset < size) {
      await beforeCopy?.()
      const available = this.socket.readableLength
      const piece =
        available > 0
          ? (this.socket.read(Math.min(size - offset, available)) as Buffer | null)
          : null
      if (piece) {
        piece.copy(result, offset)
        offset += piece.length
        continue
      }
      await this.readable(begun || offset > 0)
    }
    return result
  }

  /** Resolves when more bytes may be read; rejects when the socket has ended, closed or failed. */
  private readable(midFrame: boolean) {
    const gone = (cause?: Error) =>
      new RunnerFrameError(midFrame ? 'runner_frame_truncated' : 'runner_disconnected', { cause })

    if (this.failure) {
      return Promise.reject(gone(this.failure))
    }
    if (this.socket.readableEnded || this.socket.destroyed) {
      return Promise.reject(gone(this.socket.errored ?? undefined))
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.socket.off('readable', onReadable)
        this.socket.off('end', onEnd)
        this.socket.off('close', onEnd)
        this.socket.off('error', onError)
      }

      const onReadable = () => {
        cleanup()
        resolve()
      }

      const onEnd = () => {
        cleanup()
        reject(gone())
      }

      const onError = (error: Error) => {
        cleanup()
        reject(gone(error))
      }

      this.socket.on('readable', onReadable)
      this.socket.on('end', onEnd)
      this.socket.on('close', onEnd)
      this.socket.on('error', onError)
    })
  }

  /** One frame's bytes, unparsed, for a caller that parses them when it chooses. */
  async readBytes(maxBytes = limit, beforeCopy?: () => Promise<void>): Promise<Buffer> {
    const size = (await this.bytes(4, false, beforeCopy)).readUInt32BE()
    if (size === 0) {
      throw new RunnerFrameError('invalid_runner_frame')
    }
    if (size > maxBytes) {
      throw overLimit(maxBytes, size)
    }
    return this.bytes(size, true, beforeCopy)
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
      throw overLimit(maxBytes, data.length)
    }
    const header = Buffer.allocUnsafe(4)
    header.writeUInt32BE(data.length)
    await new Promise<void>((resolve, reject) =>
      this.socket.write(Buffer.concat([header, data]), (error) =>
        error ? reject(new RunnerFrameError('runner_disconnected', { cause: error })) : resolve(),
      ),
    )
  }
}

function overLimit(limitBytes: number, sizeBytes: number) {
  return new RunnerFrameError('runner_frame_limit', { size: { limitBytes, sizeBytes } })
}

/** A frame's bytes as the object they must hold. */
export function parseFrame(bytes: Buffer): Record<string, unknown> {
  const value = parsedJson(bytes)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RunnerFrameError('invalid_runner_frame')
  }
  return value as Record<string, unknown>
}

/** The bytes' JSON value, or undefined: a `SyntaxError` quotes the frame, so none is kept. */
function parsedJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    return undefined
  }
}

export async function readBounded(stream: AsyncIterable<Uint8Array>, maxBytes = limit / 2) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > maxBytes) {
      throw overLimit(maxBytes, size)
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
