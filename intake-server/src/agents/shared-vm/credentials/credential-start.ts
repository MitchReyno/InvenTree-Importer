// The start each credential management process runs before it serves (design decision 3), which
// the rollback conversion also runs before it chooses: half-made versions are swept, a login a
// stopped process recorded is placed, then the import runs.
import type { RetireClient } from './credential-command.ts'
import { importLegacyClaude, importLegacyCodex } from './credential-import.ts'
import { finishRecordedChange } from './credential-intent.ts'
import type { VersionStore } from './credential-versions.ts'

/**
 * The keeper a start reaches. The rollback conversion starts without it: the import then makes
 * new versions rather than reuse one the keeper may have retired.
 */
export interface StartKeeper {
  keeper: RetireClient
}

/**
 * Before Claude's process serves: a half-made version is swept, then the import runs, which
 * finishes a recorded import first.
 */
export async function prepareClaude(
  paths: { claudeStore: string },
  tokens: VersionStore,
  start?: StartKeeper,
) {
  await tokens.sweepIncomplete()
  await importLegacyClaude(paths.claudeStore, tokens, start?.keeper)
}

/**
 * Before Codex's process serves: a half-made version is swept, a login a stopped process recorded
 * is placed, then today's signed-in home becomes a version and the default, threads moved out.
 */
export async function prepareCodex(
  paths: { codexState: string; codexThreads: string },
  signins: VersionStore,
  start?: StartKeeper,
) {
  await signins.sweepIncomplete()
  await finishRecordedChange(signins)
  await importLegacyCodex(paths.codexState, paths.codexThreads, signins, start?.keeper)
}
