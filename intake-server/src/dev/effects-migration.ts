import { requireDrainComplete } from '#/agents/vm-drain.service.ts'
import { constants } from 'node:fs'
import { access, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { boundClaimRoot, writerClaimHeld } from '#/execution/cutover-policy.service.ts'
import { replaceDurably } from '#/execution/ownership.service.ts'
import { bindManualClaimLocation } from '#/review/cutover.service.ts'
import {
  activateEffectsDeployment,
  effectsRunnerConfigNames,
} from '#/operations/effects-activation.service.ts'
import { readRunnerConfig } from '#/review/runner/runner-config.ts'
import { parseDevState, readDevState, type FakeDevState } from './state.ts'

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
  await requireDrainComplete(pool, state.identity.actor, state.identity.target)
  // The dev state is replaced in its own directory after the switch, so that must be writable first.
  await access(root, constants.W_OK).catch((error: unknown) => {
    throw new Error('development_state_unwritable', { cause: error })
  })
  // A fresh state's earlier writer may not have applied yet, so nothing has bound its gate. Setup
  // created that gate and this runs with the runner stopped, so no claim there means it has exited.
  // TODO(#680): binds before the command proves this pool reaches the runner's database.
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
  // The state keeps its own `retained/` spellings, which must name the files the command wrote at
  // their resolved paths.
  const names = effectsRunnerConfigNames(result.deploymentId)
  const paths = {
    stage: join(root, 'retained', names.stage),
    verify: join(root, 'retained', names.verify),
  }
  for (const [spelled, written] of [
    [paths.stage, result.stageRunnerConfigPath],
    [paths.verify, result.verifyRunnerConfigPath],
  ]) {
    if ((await realpath(spelled)) !== (await realpath(written))) {
      throw new Error('development_state_paths_changed')
    }
  }
  const migrated: FakeDevState = {
    ...state,
    runnerConfig: await readRunnerConfig(paths.stage),
    runnerConfigPath: paths.stage,
    verifyRunnerConfigPath: paths.verify,
  }
  const migratedBytes = JSON.stringify(migrated)
  // Only a state its own reader accepts replaces the current one.
  await parseDevState(root, migratedBytes)
  // Setup alone writes the dev state, under the launcher's lock; a state that changed since it was
  // read is not the one this migration was planned from.
  if ((await readFile(join(root, 'app.json'), 'utf8')) !== stateBytes) {
    throw new Error('development_state_changed')
  }
  await replaceDurably(join(root, 'app.json'), migratedBytes)
  return 'migrated'
}
