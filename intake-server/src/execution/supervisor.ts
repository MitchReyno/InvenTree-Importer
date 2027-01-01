import { fork } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { ExternalGate } from './ownership.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import type { StockSnapshot } from './authority.service.ts'
import type {
  RecordFilesInput,
  RecordFilesResult,
} from './record-files/record-files-apply.service.ts'
import type { Level } from '#/events/log.ts'
import { parseLogLevel, writeWhole } from '#/events/log.ts'

export interface WorkerInput {
  databaseUrl: string
  gateRoot: string
  claimToken: string
  runId: string
  profile: TargetProfile
  mediaBlobRoot?: string
  recoveryIds: string[]
  /** Set to send the settled round's provenance files instead of its effects. */
  recordFiles?: RecordFilesInput
  /** The supervisor's validated level: `applyChildEnvironment` doesn't pass it on. */
  logLevel: Level
}
export type SupervisorInput = Omit<WorkerInput, 'claimToken' | 'recoveryIds' | 'logLevel'> & {
  recoveryIds?: string[]
}

/** Scheduler handlers call this seam; only the child receives mutation credentials.
 * The claim survives parent death. No second supervisor may steal it.
 */
export const startApply = (input: Omit<SupervisorInput, 'recordFiles'>) =>
  startChild<StockSnapshot>(input)

/** The same child and claim, sending only a settled round's provenance files. */
export const startRecordFiles = (
  input: Omit<SupervisorInput, 'recoveryIds'> & { recordFiles: RecordFilesInput },
) => startChild<RecordFilesResult>(input)

/** What the apply child gets of the runner's environment: nothing secret. */
export function applyChildEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { PATH, NODE_EXTRA_CA_CERTS } = env
  // Without the second, writes to an InvenTree with a private certificate authority would fail.
  return { PATH, ...(NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS } : {}) }
}

async function startChild<Result>(input: SupervisorInput) {
  const logLevel = parseLogLevel(process.env.INTAKE_LOG_LEVEL)
  const gate = new ExternalGate(input.gateRoot)
  const claim = await gate.claim()
  const child = fork(fileURLToPath(new URL('./worker-main.ts', import.meta.url)), [], {
    execArgv: ['--import', 'tsx'],
    env: applyChildEnvironment(process.env),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  })
  // The child's lines are already redacted records, so each is relayed unchanged. As with the
  // process log, a stderr that fails stops the relay rather than the runner.
  let relaying = true
  createInterface({ input: child.stderr!, crlfDelay: Infinity }).on('line', (line) => {
    if (!relaying) {
      return
    }
    try {
      writeWhole(2, `${line}\n`)
    } catch {
      relaying = false
    }
  })
  let result: Result | undefined
  child.on('message', (message: { kind?: string; result?: Result }) => {
    if (message.kind === 'result') {
      result = message.result
    }
  })
  const completed = (async () => {
    const [code, signal] = await once(child, 'exit')
    // 'exit' proves this one physical apply child is reaped, even if no result arrived.
    await claim.releaseAfterReap()
    if (code !== 0 || signal || !result) {
      throw new Error('apply_interrupted_inspect_original_run')
    }
    return result
  })()
  // Attach immediately: a caller may be doing cancellation before awaiting completion.
  void completed.catch(() => undefined)
  child.send({
    ...input,
    recoveryIds: input.recoveryIds ?? [],
    claimToken: claim.token,
    logLevel,
  } satisfies WorkerInput)
  return {
    child,
    completed,
    async stop() {
      // One that has just ended has no channel left.
      if (child.connected) {
        child.send({ kind: 'stop' }, () => undefined)
      }
      return completed
    },
  }
}
