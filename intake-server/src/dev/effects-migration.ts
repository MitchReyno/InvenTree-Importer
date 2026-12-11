import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { replaceDurably } from '#/execution/ownership.ts'
import { activateEffectsDeployment } from '#/operations/effects-activation.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { readDevState, type FakeDevState } from './state.ts'

/** Where a migrated dev state keeps its `/3` writer's and earlier runner's configurations. */
function devEffectsRunnerPaths(root: string) {
  return {
    stage: join(root, 'retained/runner-effects-3.json'),
    verify: join(root, 'retained/runner-verify.json'),
  }
}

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
  const paths = devEffectsRunnerPaths(root)
  await activateEffectsDeployment(
    pool,
    {
      runnerConfigPath: state.runnerConfigPath,
      stageRunnerConfigPath: paths.stage,
      verifyRunnerConfigPath: paths.verify,
      actorId: state.identity.actor,
    },
    options,
  )
  const migrated: FakeDevState = {
    ...state,
    runnerConfig: await readRunnerConfig(paths.stage),
    runnerConfigPath: paths.stage,
    verifyRunnerConfigPath: paths.verify,
  }
  // Setup alone writes the dev state, under the launcher's lock; a state that changed since it was
  // read is not the one this migration was planned from.
  if ((await readFile(join(root, 'app.json'), 'utf8')) !== stateBytes) {
    throw new Error('development_state_changed')
  }
  await replaceDurably(join(root, 'app.json'), JSON.stringify(migrated))
  return 'migrated'
}
