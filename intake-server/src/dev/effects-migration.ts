import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { boundClaimRoot, writerClaimHeld } from '#/execution/cutover-policy.ts'
import { replaceDurably } from '#/execution/ownership.ts'
import { bindManualClaimLocation } from '#/review/cutover.ts'
import { activateEffectsDeployment } from '#/operations/effects-activation.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { readDevState, type FakeDevState } from './state.ts'

/**
 * Moves `pnpm dev`'s owned fake from `owned-fake-effects/1` to `/3` through the packaged
 * activation command, so development exercises the path deployments use. The dev state is
 * rewritten last, in one replacement, so a crash before it leaves the stock state for a rerun to
 * finish. Call it with the app's runner stopped; a state already on `/3` is left unchanged.
 */
export async function migrateDevEffects(
  pool: Pool,
  root: string,
  options: { enabled: boolean },
): Promise<'migrated' | 'current'> {
  if (!options.enabled) {
    throw new Error('effects_activation_disabled')
  }
  const stateBytes = await readFile(join(root, 'app.json'), 'utf8')
  const state = await readDevState(root)
  if (state.version !== 1) {
    throw new Error('fake_development_state_required')
  }
  if (state.runnerConfig.profile.effectsCapability === STAGE_EFFECTS_CAPABILITY) {
    return 'current'
  }
  // The dev state is replaced in its own directory after the switch, so that must be writable first.
  await access(root, constants.W_OK).catch(() => {
    throw new Error('development_state_unwritable')
  })
  // A fresh state's earlier writer may not have applied yet, so nothing has bound its gate. Setup
  // created that gate and this runs with the runner stopped, so no claim there means it has exited.
  if (!(await boundClaimRoot(pool, state.identity.target))) {
    await bindManualClaimLocation(pool, {
      runnerConfigPath: state.runnerConfigPath,
      earlierWriterExited: !(await writerClaimHeld(state.runnerConfig.gateRoot)),
    })
  }
  // The configurations go beside the earlier runner's, in `retained/`.
  const result = await activateEffectsDeployment(
    pool,
    { runnerConfigPath: state.runnerConfigPath, actorId: state.identity.actor },
    options,
  )
  const migrated: FakeDevState = {
    ...state,
    runnerConfig: await readRunnerConfig(result.stageRunnerConfigPath),
    runnerConfigPath: result.stageRunnerConfigPath,
    verifyRunnerConfigPath: result.verifyRunnerConfigPath,
  }
  // Setup alone writes the dev state, under the launcher's lock; a state that changed since it was
  // read is not the one this migration was planned from.
  if ((await readFile(join(root, 'app.json'), 'utf8')) !== stateBytes) {
    throw new Error('development_state_changed')
  }
  await replaceDurably(join(root, 'app.json'), JSON.stringify(migrated))
  return 'migrated'
}
