import { spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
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

/** How long past its deadline a supervisor may take to end its decoder and exit. */
const SUPERVISOR_GRACE_MS = 5_000
/** How long the pipes may stay open after the supervisor exits, before the caller stops waiting. */
const PIPE_CLOSE_GRACE_MS = 2_000
/** How long a supervisor asked to end a late decode may take to reap it before it is killed. */
const SUPERVISOR_REAP_MS = 2_000

/** The two process groups a host decode runs in: its supervisor's and its decoder's. */
export interface DecoderGroups {
  supervisor: number
  decoder: number
}

export interface DecoderChildOptions {
  /** Receives both process groups once the supervisor reports the decoder's. */
  onStart?: (groups: DecoderGroups) => void
  /** Ends the decode early; it then fails as interrupted. */
  signal?: AbortSignal
}

/**
 * Kills a process group that may already have ended. macOS can answer EPERM while a killed group's
 * last members wait to be reaped, so that also counts as ended.
 */
function endProcessGroup(group: number | undefined) {
  if (group === undefined) {
    return
  }
  try {
    process.kill(-group, 'SIGKILL')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH' && code !== 'EPERM') {
      throw error
    }
  }
}

/** Reads the decoder's process ID, which the supervisor writes as its only stderr line. */
function decoderPid(supervisor: ChildProcessByStdio<Writable, Readable, Readable>) {
  return new Promise<number | undefined>((resolve) => {
    let text = ''
    supervisor.stderr.on('data', (chunk: Buffer) => {
      text += String(chunk)
      const end = text.indexOf('\n')
      if (end >= 0) {
        const pid = Number(text.slice(0, end))
        resolve(Number.isSafeInteger(pid) && pid > 1 ? pid : undefined)
      }
    })
    supervisor.stderr.once('close', () => resolve(undefined))
  })
}

/**
 * Waits for the supervisor's pipes to close, bounded by its deadline plus a grace period and by a
 * short wait once the supervisor has exited. Returns its exit code, or `undefined` if a bound ran out.
 */
async function closed(supervisor: ChildProcess, deadlineMs: number) {
  let overall: NodeJS.Timeout | undefined
  let afterExit: NodeJS.Timeout | undefined
  try {
    return await new Promise<{ code: number | null } | undefined>((resolve, reject) => {
      overall = setTimeout(() => resolve(undefined), deadlineMs + SUPERVISOR_GRACE_MS)
      supervisor.once('exit', () => {
        afterExit = setTimeout(() => resolve(undefined), PIPE_CLOSE_GRACE_MS)
      })
      supervisor.once('close', (code: number | null) => resolve({ code }))
      supervisor.once('error', reject)
    })
  } finally {
    clearTimeout(overall)
    clearTimeout(afterExit)
  }
}

/** Settles once the supervisor has exited and been reaped, or never started. */
function supervisorExit(supervisor: ChildProcess) {
  return new Promise<void>((resolve) => {
    supervisor.once('exit', () => resolve())
    supervisor.once('error', () => resolve())
  })
}

/**
 * Ends a decode whose pipes did not close within the runner's bounds. The decoder's group is
 * killed first, then the supervisor is asked to end anything left and exit; one that has not
 * exited within the reap window is killed. Returns only once the supervisor has exited.
 */
async function endLateDecode(
  supervisor: ChildProcess,
  exited: Promise<void>,
  decoderGroup: number | undefined,
) {
  endProcessGroup(decoderGroup)
  supervisor.kill('SIGTERM')
  const reaped = await Promise.race([exited.then(() => true), delay(SUPERVISOR_REAP_MS, false)])
  if (!reaped) {
    endProcessGroup(supervisor.pid)
    await exited
  }
}

/**
 * Runs one framed packet through the decoder program as a plain host child under its supervisor
 * and returns its stdout. Follows `launchDecoder`: the container's Node flags, its output bound
 * and a 25-second deadline, and `decoder_interrupted` for a non-zero exit, output past the bound
 * or the deadline. It also fails on a stdin write error, which `launchDecoder` leaves to the exit,
 * on a decoder that leaves a descendant running, and when `signal` aborts. The decoder gets only
 * `PATH`. The runner waits, within a bound, for the pipes to close. If they do not, it ends the
 * decoder's group and waits for the supervisor to exit, killing it if it must, before it returns or
 * throws, so no decoder or supervisor outlives its request.
 */
export async function runDecoderChild(
  packet: Buffer,
  limits: DecoderChildLimits = HOST_DECODER_LIMITS,
  options: DecoderChildOptions = {},
): Promise<Buffer> {
  if (options.signal?.aborted) {
    throw new Error('decoder_interrupted')
  }
  const command = [process.execPath, ...DECODER_NODE_FLAGS, ...limits.program]
  const supervisor = spawn(
    process.execPath,
    [SUPERVISOR, String(limits.deadlineMs), String(process.pid), ...command],
    { detached: true, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  const exited = supervisorExit(supervisor)
  let decoderGroup: number | undefined
  const reported = decoderPid(supervisor).then((decoder) => {
    decoderGroup = decoder
    if (supervisor.pid !== undefined && decoder !== undefined) {
      options.onStart?.({ supervisor: supervisor.pid, decoder })
    }
  })

  const chunks: Buffer[] = []
  let length = 0
  let stopped = false
  let stdinFailed = false
  // SIGTERM asks the supervisor to end the decoder's group, reap the decoder and exit.
  const stop = () => {
    stopped = true
    supervisor.kill('SIGTERM')
  }
  supervisor.stdout.on('data', (chunk: Buffer) => {
    length += chunk.length
    if (length > limits.outputLimitBytes) {
      stop()
    } else {
      chunks.push(chunk)
    }
  })
  supervisor.stdin.on('error', () => {
    stdinFailed = true
  })
  options.signal?.addEventListener('abort', stop, { once: true })
  supervisor.stdin.end(packet)

  let outcome: { code: number | null } | undefined
  try {
    outcome = await closed(supervisor, limits.deadlineMs)
    if (outcome === undefined || outcome.code !== 0 || stopped || stdinFailed) {
      throw new Error('decoder_interrupted')
    }
    return Buffer.concat(chunks)
  } finally {
    options.signal?.removeEventListener('abort', stop)
    if (outcome === undefined) {
      await endLateDecode(supervisor, exited, decoderGroup)
    }
    supervisor.stdout.destroy()
    supervisor.stderr.destroy()
    await reported
    // The supervisor has exited; a decoder it reported late, or failed to end, is ended here.
    endProcessGroup(decoderGroup)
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
