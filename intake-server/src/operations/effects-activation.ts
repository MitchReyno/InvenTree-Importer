import { randomUUID } from 'node:crypto'
import { link, open, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { Pool } from 'pg'
import { canonical, strictJson } from '@invimport/contracts/json'
import { requireGateWitnesses } from '#/execution/cutover-bind.ts'
import {
  boundClaimRoot,
  fenceEffectsCutover,
  retainedDeploymentExists,
  targetCutover,
} from '#/execution/cutover-policy.ts'
import {
  EFFECTS_CAPABILITY,
  RECORD_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { type Activation, ExternalGate, publishExclusive } from '#/execution/ownership.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { switchManualEffectsDeployment } from '#/review/cutover.ts'
import type { ManualRunnerConfig } from '#/review/runner.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'

/**
 * Whether this build may activate a target's `/3` effects deployment. Shipped false: no target
 * crosses the `bench-effects-plan/3` boundary before the switch-on build flips it.
 */
export const EFFECTS_ACTIVATION_ENABLED = false

export interface EffectsActivationInput {
  /** The earlier runner's own retained configuration. */
  runnerConfigPath: string
  /** Where the `/3` writer's configuration is written. */
  stageRunnerConfigPath: string
  /** Where the earlier runner's verify-only configuration is written. */
  verifyRunnerConfigPath: string
  actorId: string
  /** The `/3` deployment's origin; by default the canonical spelling of the earlier listener. */
  origin?: string
  /** The earlier origin retyped, needed when it spells the listener another way. */
  confirmInventory?: string
}

export interface EffectsActivation {
  outcome: 'activated' | 'already_active'
  deploymentId: string
  cutoverId: string
  retiredRunIds: string[]
}

export interface EffectsActivationOptions {
  enabled: boolean
  /** For tests: runs after the switch, just before the activation is published. */
  beforePublish?: () => Promise<void>
}

interface DeploymentRow {
  id: string
  epoch: string
  target_id: string
  context_id: string
  origin: string
  continuity: string
  build: string
  capability: string
}

interface StageDeployment {
  id: string
  epoch: string
  origin: string
  cutoverId: string
  /** Whether the fence is already recorded, so this run only continues it. */
  fenced: boolean
  switched: boolean
}

/** Earlier deployments a cutover moves from: the owned fake's first and second effects versions. */
const EARLIER_EFFECTS_CAPABILITIES: readonly string[] = [
  EFFECTS_CAPABILITY,
  RECORD_EFFECTS_CAPABILITY,
]

/**
 * The trusted activation of a target's `/3` effects deployment, over the cutover's own seams: it
 * provisions the `/3` deployment, fences earlier approvals, records the switch, replaces the
 * activation in the earlier runner's gate and writes the `/3` writer's and the earlier runner's
 * verify-only configurations. Every check runs before the first change. A switch still blocked by
 * earlier work leaves only the fence; running it again continues from there, and once activated a
 * rerun changes nothing.
 */
export async function activateEffectsDeployment(
  pool: Pool,
  input: EffectsActivationInput,
  options: EffectsActivationOptions,
): Promise<EffectsActivation> {
  if (!options.enabled) {
    throw new Error('effects_activation_disabled')
  }
  const earlier = await readRunnerConfig(input.runnerConfigPath)
  requireEarlierRunner(earlier)
  const outputs = await resolveOutputs(input, earlier.gateRoot)
  const deployment = await earlierDeployment(pool, earlier)
  const stage = await stageDeployment(pool, input, deployment)
  await requireSameInventory(pool, input, deployment, stage)
  const activation = stageActivation(deployment, stage)
  await requireSameGateVolume(pool, earlier.gateRoot, deployment, activation)
  const configs = runnerConfigs(earlier, stage)
  const pendingConfigs = await configsToWrite(outputs, configs)

  if (!stage.fenced) {
    await fence(pool, deployment, stage, input.actorId)
  }
  const switched = await switchManualEffectsDeployment(pool, { cutoverId: stage.cutoverId })
  await options.beforePublish?.()
  const replaced = await publishActivation(
    earlier.gateRoot,
    earlierActivation(deployment),
    activation,
  )
  for (const [path, bytes] of pendingConfigs) {
    await publishExclusive(path, bytes)
  }
  const unchanged = stage.switched && !replaced && pendingConfigs.length === 0
  return {
    outcome: unchanged ? 'already_active' : 'activated',
    deploymentId: stage.id,
    cutoverId: stage.cutoverId,
    retiredRunIds: switched.retiredRunIds,
  }
}

/** The earlier writer of an owned fake, not a verify-only runner or a `/3` one. */
function requireEarlierRunner(earlier: ManualRunnerConfig) {
  const capability = earlier.profile.effectsCapability
  if (
    earlier.profile.kind !== 'owned-disposable' ||
    earlier.verifyOnly ||
    !capability ||
    !EARLIER_EFFECTS_CAPABILITIES.includes(capability)
  ) {
    throw new Error('effects_activation_runner_refused')
  }
}

/**
 * Where the two configurations go, resolved through their existing parent directories, before
 * anything changes. Each is a distinct file outside the gate, since the writer reads every file in
 * `witnesses/` as a witness, and neither is the configuration the command reads.
 */
async function resolveOutputs(input: EffectsActivationInput, gateRoot: string) {
  const refused = new Error('effects_runner_configuration_path_refused')

  const resolveFile = async (path: string) => {
    const parent = await realpath(dirname(path)).catch(() => null)
    if (!parent) {
      throw refused
    }
    return join(parent, basename(path))
  }

  const stage = await resolveFile(input.stageRunnerConfigPath)
  const verify = await resolveFile(input.verifyRunnerConfigPath)
  const runner = await realpath(input.runnerConfigPath)
  const gate = await realpath(gateRoot).catch(() => null)

  const insideGate = (path: string) =>
    gate !== null && (path === gate || path.startsWith(gate + sep))

  const distinct = new Set([stage, verify, runner]).size === 3
  if (!distinct || insideGate(stage) || insideGate(verify)) {
    throw refused
  }
  return { stage, verify }
}

/** The runner's own deployment row, which its configuration must describe exactly. */
async function earlierDeployment(pool: Pool, earlier: ManualRunnerConfig) {
  const result = await pool.query<DeploymentRow>('SELECT * FROM executor_deployment WHERE id=$1', [
    earlier.deploymentId,
  ])
  const deployment = result.rows[0]
  const describes =
    deployment &&
    deployment.target_id === earlier.profile.targetId &&
    deployment.context_id === earlier.profile.contextId &&
    deployment.origin === earlier.profile.origin &&
    deployment.capability === earlier.profile.effectsCapability
  if (!describes) {
    throw new Error('earlier_runner_configuration_mismatch')
  }
  const target = await pool.query<{ current_context_id: string | null }>(
    'SELECT current_context_id FROM target WHERE id=$1',
    [deployment.target_id],
  )
  if (target.rows[0]?.current_context_id !== deployment.context_id) {
    throw new Error('effects_target_context_changed')
  }
  return deployment
}

/** The target's recorded `/3` deployment if a fence exists, else a new one to provision. */
async function stageDeployment(
  pool: Pool,
  input: EffectsActivationInput,
  deployment: DeploymentRow,
): Promise<StageDeployment> {
  const cutover = await targetCutover(pool, deployment.target_id)
  if (!cutover) {
    return {
      id: randomUUID(),
      epoch: randomUUID(),
      origin: input.origin ?? canonicalLoopback(deployment.origin),
      cutoverId: randomUUID(),
      fenced: false,
      switched: false,
    }
  }
  const recorded = await pool.query<DeploymentRow>(
    'SELECT * FROM executor_deployment WHERE id=$1',
    [cutover.deploymentId],
  )
  const row = recorded.rows[0]
  if (input.origin !== undefined && input.origin !== row.origin) {
    throw new Error('cutover_conflict')
  }
  return {
    id: row.id,
    epoch: row.epoch,
    origin: row.origin,
    cutoverId: cutover.id,
    fenced: true,
    switched: Boolean(cutover.switchedAt),
  }
}

/** The listener an owned origin names, spelled the one way a new deployment may spell it. */
function canonicalLoopback(origin: string) {
  const url = new URL(origin)
  url.hostname = '127.0.0.1'
  return url.origin
}

/**
 * The `/3` origin must name the earlier deployment's listener. When the earlier origin spells it
 * another way (`[::1]` or `localhost`), two processes could still answer the two spellings, so the
 * operator confirms they reach one inventory by retyping the earlier origin.
 */
async function requireSameInventory(
  pool: Pool,
  input: EffectsActivationInput,
  deployment: DeploymentRow,
  stage: StageDeployment,
) {
  const url = new URL(stage.origin)
  if (url.origin !== stage.origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error('deployment_origin_not_canonical')
  }
  const listeners = await pool.query<{ same: boolean }>(
    'SELECT public.executor_origin_listener($1)=public.executor_origin_listener($2) AS same',
    [deployment.origin, stage.origin],
  )
  if (!listeners.rows[0].same) {
    throw new Error('cutover_inventory_mismatch')
  }
  const spelledAlike = stage.origin === deployment.origin
  if (!spelledAlike && input.confirmInventory !== deployment.origin) {
    throw new Error('effects_inventory_unconfirmed')
  }
}

/** The earlier deployment's own enabled activation, as provisioning wrote it. */
function earlierActivation(deployment: DeploymentRow): Activation {
  return {
    enabled: true,
    deploymentId: deployment.id,
    epoch: deployment.epoch,
    targetId: deployment.target_id,
    contextId: deployment.context_id,
    origin: deployment.origin,
    continuity: deployment.continuity,
    build: deployment.build,
    capability: deployment.capability,
  }
}

function stageActivation(deployment: DeploymentRow, stage: StageDeployment): Activation {
  return {
    enabled: true,
    deploymentId: stage.id,
    epoch: stage.epoch,
    targetId: deployment.target_id,
    contextId: deployment.context_id,
    origin: stage.origin,
    continuity: deployment.continuity,
    build: STAGE_EFFECTS_BUILD,
    capability: STAGE_EFFECTS_CAPABILITY,
  }
}

/**
 * The claim location is bound by path, so the earlier runner, the upgrade step and this switch
 * must see one gate volume there. This process checks what it can see: the runner's gate is the
 * target's bound claim location, holds the earlier deployment's activation (or the `/3` one, on a
 * rerun) and the witness of every create the earlier writer sent. Another volume at that path,
 * or a copy elsewhere, fails one of them.
 */
async function requireSameGateVolume(
  pool: Pool,
  gateRoot: string,
  deployment: DeploymentRow,
  activation: Activation,
) {
  const mismatch = new Error('effects_gate_volume_mismatch')
  const seen = await realpath(gateRoot).catch(() => null)
  const bound = await boundClaimRoot(pool, deployment.target_id)
  // A deployment from before the claim location names its gate only through the upgrade step's
  // bind, and the switch refuses until then; refusing here leaves no fence behind.
  if (!bound && (await retainedDeploymentExists(pool, deployment.target_id))) {
    throw new Error('claim_location_unbound')
  }
  if (!seen || (bound && bound !== seen)) {
    throw mismatch
  }
  const current = await new ExternalGate(gateRoot).activation().catch(() => null)
  const expected = [canonical(earlierActivation(deployment)), canonical(activation)]
  if (!current || !expected.includes(canonical(current))) {
    throw mismatch
  }
  await requireGateWitnesses(pool, deployment.id, gateRoot, { inFlight: false }).catch(() => {
    throw mismatch
  })
}

/** The `/3` writer keeps the earlier runner's roles, gate and media; the earlier one verifies only. */
function runnerConfigs(earlier: ManualRunnerConfig, stage: StageDeployment) {
  const stageConfig: ManualRunnerConfig = {
    ...earlier,
    deploymentId: stage.id,
    profile: {
      ...earlier.profile,
      origin: stage.origin,
      effectsCapability: STAGE_EFFECTS_CAPABILITY,
    },
  }
  const verifyConfig: ManualRunnerConfig = { ...earlier, verifyOnly: true }
  return { stage: stageConfig, verify: verifyConfig }
}

/**
 * The configurations still to write. One already written must hold the same configuration, so a
 * rerun finds it unchanged and an operator's other file is never replaced.
 */
async function configsToWrite(
  outputs: { stage: string; verify: string },
  configs: ReturnType<typeof runnerConfigs>,
) {
  const pending: [string, string][] = []
  for (const [path, config] of [
    [outputs.stage, configs.stage],
    [outputs.verify, configs.verify],
  ] as const) {
    const present = await open(path, 'r').then(
      async (file) => {
        await file.close()
        return true
      },
      (error: { code?: string }) => {
        if (error.code === 'ENOENT') {
          return false
        }
        throw error
      },
    )
    if (!present) {
      pending.push([path, JSON.stringify(config)])
      continue
    }
    // Read as the runner reads it, mode and owner included, so a file it would refuse is refused now.
    const existing = await readRunnerConfig(path)
    if (canonical(existing) !== canonical(config)) {
      throw new Error('effects_runner_configuration_conflict')
    }
  }
  return pending
}

/** The `/3` deployment row and the fence, together, under the target lock the fence takes. */
async function fence(
  pool: Pool,
  deployment: DeploymentRow,
  stage: StageDeployment,
  actorId: string,
) {
  await executorTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        stage.id,
        stage.epoch,
        deployment.target_id,
        deployment.context_id,
        stage.origin,
        deployment.continuity,
        STAGE_EFFECTS_BUILD,
        STAGE_EFFECTS_CAPABILITY,
      ],
    )
    await fenceEffectsCutover(client, {
      cutoverId: stage.cutoverId,
      targetId: deployment.target_id,
      deploymentId: stage.id,
      actorId,
    })
  })
}

/**
 * Replaces the earlier activation with the `/3` one in the same gate directory, but only the exact
 * enabled earlier activation: an operator who disables or changes the gate meanwhile keeps their
 * file. There is no gate lock to take, so the predecessor is first moved aside by rename and
 * checked there, and the `/3` activation is linked into place, which fails if anything was written
 * at the path in between. The gate holds no activation for that moment, and writers refuse it.
 * Returns whether it changed anything; the `/3` activation already in place is a rerun.
 */
async function publishActivation(gateRoot: string, predecessor: Activation, next: Activation) {
  const path = join(gateRoot, 'activation.json')
  const changed = new Error('effects_gate_activation_changed')
  const nextBytes = canonical(next)
  if (sameActivation(await readFile(path, 'utf8'), next)) {
    return false
  }
  const aside = join(gateRoot, `.${randomUUID()}.previous`)
  await rename(path, aside)
  if (!sameActivation(await readFile(aside, 'utf8'), predecessor)) {
    // Put it back unless someone has written the path since; theirs then stands.
    await link(aside, path).catch(() => undefined)
    await unlink(aside)
    throw changed
  }
  try {
    await publishExclusive(path, nextBytes)
  } catch (error) {
    await link(aside, path).catch(() => undefined)
    await unlink(aside)
    if ((error as { code?: string }).code === 'EEXIST') {
      throw changed
    }
    throw error
  }
  await unlink(aside)
  return true
}

function sameActivation(bytes: string, expected: Activation) {
  try {
    return canonical(strictJson(bytes)) === canonical(expected)
  } catch {
    return false
  }
}
