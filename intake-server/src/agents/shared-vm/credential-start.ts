// The start each credential management process runs before it serves (design decision 3), which
// the rollback conversion also runs before it chooses: half-made versions are swept, a change a
// stopped process recorded is finished, then the import runs.
import type { EventLog } from '#/events/log.ts'

import type { CodexAccount } from './codex-login.ts'
import type { RetireClient } from './credential-command.ts'
import { importLegacyClaude, importLegacyCodex } from './credential-import.ts'
import { finishAtStart, finishRecordedChange, type KeeperRetry } from './credential-intent.ts'
import type { VersionStore } from './credential-versions.ts'

/**
 * The keeper a start reaches, and how long it waits for one it can't. The rollback conversion
 * starts without it: a recorded removal is then left for the next start, and the import makes new
 * versions rather than reuse one the keeper may have retired.
 */
export interface StartKeeper {
  keeper: RetireClient
  retry?: KeeperRetry
  /** Where the start's records go; none are kept by default. */
  log?: EventLog
}

/**
 * Before Claude's process serves: a half-made version is swept, a change a stopped process recorded
 * is finished, then the import runs, which finishes a recorded import first.
 */
export async function prepareClaude(
  paths: { claudeStore: string },
  tokens: VersionStore,
  start?: StartKeeper,
) {
  await tokens.sweepIncomplete()
  if (start) {
    await finishAtStart(tokens, { keeper: start.keeper }, start.retry, start.log)
  } else {
    await finishRecordedChange(tokens)
  }
  await importLegacyClaude(paths.claudeStore, tokens, start?.keeper)
}

/**
 * Before Codex's process serves: a half-made version is swept, a change a stopped process recorded
 * is finished, then today's signed-in home becomes a version and the default, threads moved out.
 * `account` is the process's, which signs a recorded sign-out out with `start`'s keeper.
 */
export async function prepareCodex(
  paths: { codexState: string; codexThreads: string },
  signins: VersionStore,
  live?: StartKeeper & { account: CodexAccount },
) {
  await signins.sweepIncomplete()
  if (live) {
    await live.account.finishPendingChange(live.retry)
  } else {
    await finishRecordedChange(signins)
  }
  await importLegacyCodex(paths.codexState, paths.codexThreads, signins, live?.keeper)
}
