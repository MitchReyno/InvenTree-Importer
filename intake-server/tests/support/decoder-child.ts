import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MEDIA_DECODER_HEADER_MAX_BYTES } from '@invimport/contracts/media'
import {
  checkedGridInput,
  checkedLogoMatchInput,
  checkedPreviewInput,
  MEDIA_LIMITS,
} from '@invimport/media-decoder/protocol'
import { previewPacket } from '#/media/decoder-runner.ts'
import {
  parseGridOutput,
  parseLogoMatchOutput,
  parsePreviewOutput,
} from '#/media/decoder-output.ts'
import type { SessionImageOperations } from '#/agents/tools/image-tools.ts'

const DECODER_MAIN = fileURLToPath(
  new URL('../../../media-decoder/src/decoder-main.ts', import.meta.url),
)
const SUPERVISOR = fileURLToPath(new URL('./host-decoder-supervisor.ts', import.meta.url))

/** The in-process limits the decoder container passes to Node (`launchDecoder`). */
const DECODER_NODE_FLAGS = ['--max-old-space-size=256', '--disallow-code-generation-from-strings']

/** The decoder's own deadline inside its container; here the supervisor enforces it. */
const HOST_DECODER_DEADLINE_MS = 25_000

/** How a host decoder child is bounded, and what it runs. */
export interface DecoderChildLimits {
  /** Output past this many bytes ends the child. */
  outputLimitBytes: number
  /** The supervisor ends the child this long after it starts. */
  deadlineMs: number
  /** The Node arguments naming what to run after the decoder's Node flags. */
  program: readonly string[]
}

/** `launchDecoder`'s output bound and deadline, running the real decoder program. */
export const HOST_DECODER_LIMITS: DecoderChildLimits = Object.freeze({
  outputLimitBytes: MEDIA_LIMITS.totalOutputBytes + MEDIA_DECODER_HEADER_MAX_BYTES,
  deadlineMs: HOST_DECODER_DEADLINE_MS,
  program: Object.freeze([DECODER_MAIN]),
})

/** Ends a child's process group, which has already ended when the child closed normally. */
function endProcessGroup(group: number) {
  try {
    process.kill(-group, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

/**
 * Runs one framed packet through the decoder program as a plain host child under its supervisor
 * and returns its stdout. Follows `launchDecoder`: the container's Node flags, its output bound
 * and a 25-second deadline, and `decoder_interrupted` for a non-zero exit, output past the bound
 * or the deadline. It also fails on a stdin write error, which `launchDecoder` leaves to the exit.
 * The child gets only `PATH`, and the runner waits for its process group to close before it
 * returns or throws, so no decoder outlives its request. `onStart` receives that group's ID.
 */
export async function runDecoderChild(
  packet: Buffer,
  limits: DecoderChildLimits = HOST_DECODER_LIMITS,
  onStart: (group: number) => void = () => undefined,
): Promise<Buffer> {
  const command = [process.execPath, ...DECODER_NODE_FLAGS, ...limits.program]
  const child = spawn(
    process.execPath,
    [SUPERVISOR, String(limits.deadlineMs), String(process.pid), ...command],
    { detached: true, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'ignore'] },
  )
  const group = child.pid
  if (group !== undefined) {
    onStart(group)
  }
  const chunks: Buffer[] = []
  let length = 0
  let exceeded = false
  let stdinFailed = false
  child.stdout.on('data', (chunk: Buffer) => {
    length += chunk.length
    if (length > limits.outputLimitBytes) {
      exceeded = true
      if (group !== undefined) {
        endProcessGroup(group)
      }
    } else {
      chunks.push(chunk)
    }
  })
  child.stdin.on('error', () => {
    stdinFailed = true
  })
  child.stdin.end(packet)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (code !== 0 || exceeded || stdinFailed) {
      throw new Error('decoder_interrupted')
    }
    return Buffer.concat(chunks)
  } finally {
    if (group !== undefined) {
      endProcessGroup(group)
    }
  }
}

/** Runs a header and its bytes through the real decoder program on the host. */
function decoderChild(header: object, bytes: Buffer) {
  return runDecoderChild(Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), bytes]))
}

/** The image tools' operations on the real decoder program and output parsers, run in-process. */
export function childImageOperations(calls: string[] = []): SessionImageOperations {
  return {
    grid: async (input) => {
      calls.push('grid')
      checkedGridInput(input)
      const { bytes, ...header } = input
      return parseGridOutput(await decoderChild(header, bytes))
    },
    preview: async (input) => {
      calls.push('preview')
      checkedPreviewInput(input)
      const { header, pages } = previewPacket(input)
      return parsePreviewOutput(await decoderChild(header, pages))
    },
    logo: async (input) => {
      calls.push('logo')
      checkedLogoMatchInput(input)
      const { bytes, ...header } = input
      return parseLogoMatchOutput(await decoderChild(header, bytes))
    },
  }
}
