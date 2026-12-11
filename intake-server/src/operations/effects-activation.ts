import { randomUUID } from 'node:crypto'
import { link, lstat, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { Client, type Pool, type PoolClient } from 'pg'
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
  /** For tests: runs once the predecessor activation is moved aside, before the `/3` one is linked. */
  afterPredecessorAside?: () => Promise<void>
  /** For tests: replaces the file operations publication uses, to inject faults. */
  publicationFiles?: Partial<PublicationFiles>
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
  // One invocation per target from the first database read through publication; the lock is the
  // session's, so a crashed command releases it.
  const lock = await targetActivationLock(pool, earlier.profile.targetId)
  try {
    await requireRunnerDatabase(earlier, lock.identityKey)
    return await activateHolding(pool, input, options, earlier, outputs)
  } finally {
    await lock.release()
  }
}

async function activateHolding(
  pool: Pool,
  input: EffectsActivationInput,
  options: EffectsActivationOptions,
  earlier: ManualRunnerConfig,
  outputs: { stage: string; verify: string },
): Promise<EffectsActivation> {
  const deployment = await earlierDeployment(pool, earlier)
  const stage = await stageDeployment(pool, input, deployment)
  await requireSameInventory(pool, input, deployment, stage)
  const activation = stageActivation(deployment, stage)
  const gate = await requireSameGateVolume(pool, earlier.gateRoot, deployment, stage, activation)
  const configs = runnerConfigs(earlier, stage)
  const pendingConfigs = await configsToWrite(outputs, configs)

  if (!stage.fenced) {
    await fence(pool, deployment, stage, input.actorId)
  }
  const switched = await switchManualEffectsDeployment(pool, { cutoverId: stage.cutoverId })
  await options.beforePublish?.()
  await requireGateUnmoved(pool, earlier.gateRoot, gate, deployment.target_id)
  const replaced = await publishActivation(
    gate,
    { predecessor: earlierActivation(deployment), next: activation },
    {
      afterAside: options.afterPredecessorAside,
      files: { ...REAL_PUBLICATION_FILES, ...options.publicationFiles },
    },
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
 * Held on a dedicated session: the target's lock, so a second invocation for the target refuses
 * rather than waits, and a key no other invocation can name, which proves the runner's roles reach
 * this session's database.
 */
async function targetActivationLock(pool: Pool, targetId: string) {
  const key = `bench-effects-activation:${targetId}`
  const identityKey = `bench-effects-activation-identity:${randomUUID()}`
  const client: PoolClient = await pool.connect()
  const held = await client
    .query<{ held: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held', [key])
    .catch((error: unknown) => {
      client.release(true)
      throw error
    })
  if (!held.rows[0].held) {
    client.release()
    throw new Error('effects_activation_in_progress')
  }

  async function release() {
    try {
      await client.query('SELECT pg_advisory_unlock_all()')
      client.release()
    } catch {
      // Ending the session releases its advisory locks.
      client.release(true)
    }
  }

  await client
    .query('SELECT pg_advisory_lock(hashtextextended($1,0))', [identityKey])
    .catch(async (error: unknown) => {
      await release()
      throw error
    })
  return { identityKey, release }
}

/**
 * The runner's roles and its scheduler must reach the database this command switches, or its
 * configurations would point at one where the `/3` deployment doesn't exist. Advisory locks are
 * per database, and the key is this invocation's own random one, so it is unavailable to their
 * sessions only when they share this session's database; no grant or stored identity is needed,
 * and a restore of the same data elsewhere is told apart.
 */
async function requireRunnerDatabase(earlier: ManualRunnerConfig, key: string) {
  for (const url of [
    earlier.runnerDatabaseUrl,
    earlier.applyDatabaseUrl,
    earlier.schedulerDatabaseUrl,
  ]) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 })
    try {
      await client.connect()
      const probe = await client.query<{ free: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS free',
        [key],
      )
      if (probe.rows[0].free) {
        throw new Error('effects_runner_database_mismatch')
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'effects_runner_database_mismatch') {
        throw error
      }
      throw new Error('effects_runner_database_unreachable')
    } finally {
      // Ending the probe's session releases a lock it may have taken elsewhere.
      await client.end().catch(() => undefined)
    }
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

  // A case-insensitive or normalising volume can make two spellings one file.
  const spelling = (path: string) => path.normalize('NFC').toLowerCase()

  const gateSpelling = gate === null ? null : spelling(gate)

  const insideGate = (path: string) =>
    gateSpelling !== null &&
    (spelling(path) === gateSpelling || spelling(path).startsWith(gateSpelling + sep))

  const distinct = new Set([stage, verify, runner].map(spelling)).size === 3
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
 * target's bound claim location, holds the earlier deployment's activation (or the `/3` one, or
 * an interrupted publication's predecessor aside, on a rerun) and the witness of every create the
 * earlier writer sent. Another volume at that path, or a copy elsewhere, fails one of them.
 * Returns the gate's real path, which every later step uses rather than the configured spelling.
 */
async function requireSameGateVolume(
  pool: Pool,
  gateRoot: string,
  deployment: DeploymentRow,
  stage: StageDeployment,
  activation: Activation,
) {
  const mismatch = new Error('effects_gate_volume_mismatch')
  const gate = await realpath(gateRoot).catch(() => null)
  const bound = await boundClaimRoot(pool, deployment.target_id)
  // A deployment from before the claim location names its gate only through the upgrade step's
  // bind, and the switch refuses until then; refusing here leaves no fence behind.
  if (!bound && (await retainedDeploymentExists(pool, deployment.target_id))) {
    throw new Error('claim_location_unbound')
  }
  if (!gate || (bound && bound !== gate)) {
    throw mismatch
  }
  const changed = new Error('effects_gate_activation_changed')
  const kinds = { predecessor: earlierActivation(deployment), next: activation }
  const state = await publicationState(gate, kinds)
  if (state.current !== 'absent') {
    // A private, enabled activation, as a writer would accept it.
    await new ExternalGate(gate).activation().catch(() => {
      throw changed
    })
  }
  if (publicationStep(state.current, state.aside, stage.switched) === 'refuse') {
    throw changed
  }
  await requireGateWitnesses(pool, deployment.id, gate, { inFlight: false }).catch(() => {
    throw mismatch
  })
  return gate
}

/**
 * Just before publication, the configured gate must still resolve to the real path checked
 * before the switch, and that path must still be the target's claim location, so the activation
 * lands in the gate the switch checked.
 */
async function requireGateUnmoved(pool: Pool, gateRoot: string, gate: string, targetId: string) {
  const seen = await realpath(gateRoot).catch(() => null)
  const bound = await boundClaimRoot(pool, targetId)
  if (seen !== gate || (bound !== null && bound !== gate)) {
    throw new Error('effects_gate_volume_mismatch')
  }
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
    // lstat, not open: a dangling symlink occupies the path though it opens nothing.
    const present = await lstat(path).then(
      () => true,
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
    // Read as the runner reads it (a regular private file), so an entry it would refuse is refused now.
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

export interface PublicationFiles {
  publish: (path: string, bytes: string) => Promise<void>
  link: (from: string, to: string) => Promise<void>
}

interface PublicationKinds {
  predecessor: Activation
  next: Activation
}

const REAL_PUBLICATION_FILES: PublicationFiles = {
  publish: publishExclusive,
  link,
}

/** What a file in the gate holds, relative to this cutover. */
type GateFileKind = 'next' | 'predecessor' | 'other' | 'absent'

export type PublicationStep =
  'done' | 'remove_aside' | 'move_aside' | 'drop_duplicate_aside' | 'link_next' | 'refuse'

/**
 * Every on-disk state of `activation.json` and this cutover's aside, and the step publication
 * takes from it. Any state not listed is an operator's change, which publication refuses and
 * leaves as it is. The aside is removed only when the activation in place makes it redundant.
 */
export function publicationStep(
  current: GateFileKind,
  aside: GateFileKind,
  switched: boolean,
): PublicationStep {
  const state = `${current}/${aside}`
  switch (state) {
    case 'next/absent':
      return 'done'
    case 'next/predecessor':
      return 'remove_aside'
    case 'predecessor/absent':
      return 'move_aside'
    case 'predecessor/predecessor':
      return 'drop_duplicate_aside'
    case 'absent/predecessor':
      return switched ? 'link_next' : 'refuse'
    default:
      return 'refuse'
  }
}

/** The gate's activation and the aside a publication for this `/3` deployment leaves, classified. */
async function publicationState(gate: string, kinds: PublicationKinds) {
  const read = (path: string) =>
    readFile(path, 'utf8').catch((error: { code?: string }) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    })

  const classify = (bytes: string | null): GateFileKind => {
    if (bytes === null) {
      return 'absent'
    }
    if (sameActivation(bytes, kinds.next)) {
      return 'next'
    }
    return sameActivation(bytes, kinds.predecessor) ? 'predecessor' : 'other'
  }

  return {
    current: classify(await read(join(gate, 'activation.json'))),
    aside: classify(await read(asidePath(gate, kinds.next.deploymentId))),
  }
}

/** Named for the `/3` deployment, so a rerun finds an interrupted publication's predecessor. */
function asidePath(gate: string, stageId: string) {
  return join(gate, `.activation-${stageId}.previous`)
}

/**
 * Replaces the earlier activation with the `/3` one in the same gate directory, one step of
 * `publicationStep` at a time, so an interruption anywhere leaves a state a rerun continues from.
 * There is no gate lock to share with an operator who disables apply, so the predecessor is moved
 * aside by rename and checked there, and the `/3` activation is linked into place, which fails if
 * anything was written at the path meanwhile. No failure removes the aside. Returns whether it
 * changed anything.
 */
async function publishActivation(
  gate: string,
  kinds: PublicationKinds,
  hooks: { afterAside?: () => Promise<void>; files: PublicationFiles },
) {
  const path = join(gate, 'activation.json')
  const aside = asidePath(gate, kinds.next.deploymentId)
  const changed = new Error('effects_gate_activation_changed')
  let published = false
  // Each step moves to a later state; four is the longest path from any starting state.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await publicationState(gate, kinds)
    const step = publicationStep(state.current, state.aside, true)
    switch (step) {
      case 'done':
        return published
      case 'remove_aside':
      case 'drop_duplicate_aside':
        await unlink(aside)
        break
      case 'move_aside':
        await rename(path, aside)
        await hooks.afterAside?.()
        await restoreUnlessPredecessor(path, aside, kinds, hooks.files)
        break
      case 'link_next':
        await hooks.files.publish(path, canonical(kinds.next)).catch(async (error: unknown) => {
          // Someone wrote the empty path: theirs stands, and so does the aside.
          if ((error as { code?: string }).code === 'EEXIST') {
            throw changed
          }
          // Put the predecessor back if possible; the aside stays for the rerun either way.
          await hooks.files.link(aside, path).catch(() => undefined)
          throw error
        })
        published = true
        break
      case 'refuse':
        throw changed
    }
  }
  throw changed
}

/**
 * The file moved aside was changed after the state was read: link it back, and remove the aside
 * only once the path holds the same bytes again.
 */
async function restoreUnlessPredecessor(
  path: string,
  aside: string,
  kinds: PublicationKinds,
  files: PublicationFiles,
) {
  const moved = await readFile(aside, 'utf8')
  if (sameActivation(moved, kinds.predecessor)) {
    return
  }
  const restored = await files.link(aside, path).then(
    () => true,
    () => false,
  )
  if (restored && (await readFile(path, 'utf8')) === moved) {
    await unlink(aside)
  }
  throw new Error('effects_gate_activation_changed')
}

function sameActivation(bytes: string, expected: Activation) {
  try {
    return canonical(strictJson(bytes)) === canonical(expected)
  } catch {
    return false
  }
}
