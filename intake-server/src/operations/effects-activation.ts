import { requireDrainComplete } from '#/agents/vm-drain.ts'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, lstat, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { Client, type Pool, type PoolClient } from 'pg'
import { canonical, strictJson } from '@invimport/contracts/json'
import { requireGateWitnesses } from '#/execution/cutover-bind.ts'
import { boundClaimRoot, fenceEffectsCutover, targetCutover } from '#/execution/cutover-policy.ts'
import {
  EFFECTS_CAPABILITY,
  RECORD_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import {
  type Activation,
  ExternalGate,
  publishExclusive,
  requireGateRoot,
} from '#/execution/ownership.ts'
import { RUNTIME_ROLE, requiredPrivileges } from '#/db/grant-plan.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { manualGrantPlan } from '#/review/grants.ts'
import { switchManualEffectsDeployment } from '#/review/cutover.ts'
import type { ManualRunnerConfig } from '#/review/runner.ts'
import { parseRunnerConfig, readRunnerConfig } from '#/review/runner-config.ts'

/**
 * Whether this build can activate the stage effects deployment after drain admission.
 */
export const EFFECTS_ACTIVATION_ENABLED = true

export interface EffectsActivationInput {
  /** The earlier runner's own retained configuration. */
  runnerConfigPath: string
  /**
   * The provisioned directory the two configurations are written to; by default the one holding
   * the earlier runner's configuration.
   */
  configDir?: string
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
  /** The `/3` writer's configuration. */
  stageRunnerConfigPath: string
  /** The earlier runner's verify-only configuration. */
  verifyRunnerConfigPath: string
}

export interface EffectsActivationOptions {
  enabled: boolean
  /** For tests: runs once the configurations are written, just before the fence. */
  beforeFence?: () => Promise<void>
  /** For tests: runs after the fence, just before the switch. */
  beforeSwitch?: () => Promise<void>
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

/** The names of a `/3` deployment's two runner configurations, so two targets never share one. */
export function effectsRunnerConfigNames(stageId: string) {
  return { stage: `runner-effects-3-${stageId}.json`, verify: `runner-verify-${stageId}.json` }
}

/**
 * The trusted activation of a target's `/3` effects deployment, over the cutover's own seams. It
 * checks everything the switch and the writers will need, then writes the `/3` writer's and the
 * earlier runner's verify-only configurations, then fences earlier approvals, records the switch
 * and replaces the activation in the earlier runner's gate. Everything that can fail on its own
 * happens before the fence, so the irreversible switch is followed only by the publication it
 * checked. A switch still blocked by earlier work leaves the fence and the configurations;
 * running it again continues from there, and once activated a rerun changes nothing.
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
  // One invocation per target from the first database read through publication; the lock is the
  // session's, so a crashed command releases it.
  const lock = await targetActivationLock(pool, earlier.profile.targetId)
  try {
    await requireRunnerDatabase(earlier, lock.identityKey)
    await requireDrainComplete(pool, input.actorId, earlier.profile.targetId)
    return await activateHolding(pool, input, options, earlier)
  } finally {
    await lock.release()
  }
}

async function activateHolding(
  pool: Pool,
  input: EffectsActivationInput,
  options: EffectsActivationOptions,
  earlier: ManualRunnerConfig,
): Promise<EffectsActivation> {
  const deployment = await earlierDeployment(pool, earlier)
  const stage = await stageDeployment(pool, input, deployment)
  await requireSameInventory(pool, input, deployment, stage)
  const activation = stageActivation(deployment, stage)
  const gate = await requireSameGateVolume(pool, earlier.gateRoot, deployment, stage, activation)
  const configDir = await requireConfigDirectory(pool, input, gate)
  const names = effectsRunnerConfigNames(stage.id)
  const outputs = { stage: join(configDir, names.stage), verify: join(configDir, names.verify) }
  // First of the changes: a directory the writes would fail in fails here, before any fence.
  const written = await writeConfigs(outputs, runnerConfigs(earlier, stage))

  await options.beforeFence?.()
  if (!stage.fenced) {
    await fence(pool, deployment, stage, input.actorId).catch(async (error: unknown) => {
      // Named for a deployment that now never exists; a rerun provisions another.
      for (const path of written) {
        await unlink(path).catch(() => undefined)
      }
      throw error
    })
  }
  await options.beforeSwitch?.()
  const switched = await switchManualEffectsDeployment(pool, {
    cutoverId: stage.cutoverId,
    claimRoot: gate,
  })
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
  const unchanged = stage.switched && !replaced && written.length === 0
  return {
    outcome: unchanged ? 'already_active' : 'activated',
    deploymentId: stage.id,
    cutoverId: stage.cutoverId,
    retiredRunIds: switched.retiredRunIds,
    stageRunnerConfigPath: outputs.stage,
    verifyRunnerConfigPath: outputs.verify,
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
  const identities: Partial<Record<'runner' | 'apply' | 'scheduler', string>> = {}
  for (const [url, purpose] of [
    [earlier.runnerDatabaseUrl, 'runner'],
    [earlier.applyDatabaseUrl, 'apply'],
    [earlier.schedulerDatabaseUrl, 'scheduler'],
  ] as const) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 })
    const refusals = [
      'effects_runner_database_mismatch',
      'effects_runner_role_refused',
      'effects_runner_role_mismatch',
    ]
    try {
      await client.connect()
      const probe = await client.query<{ free: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS free',
        [key],
      )
      if (probe.rows[0].free) {
        throw new Error('effects_runner_database_mismatch')
      }
      identities[purpose] = await runtimeIdentity(client)
      if (!(await holdsRuntimeGrants(client, purpose))) {
        throw new Error('effects_runner_role_mismatch')
      }
    } catch (error) {
      if (error instanceof Error && refusals.includes(error.message)) {
        throw error
      }
      throw new Error('effects_runner_database_unreachable', { cause: error })
    } finally {
      // Ending the probe's session releases a lock it may have taken elsewhere.
      await client.end().catch(() => undefined)
    }
  }
  // Apply's journal and the runner's dispatch are kept apart by being different roles.
  if (identities.runner === identities.apply) {
    throw new Error('effects_runner_role_refused')
  }
}

/**
 * The login a runtime field authenticates as: a role provisioning names (`intake_…`), with no
 * authority beyond its grants. A superuser, a role that can create roles or databases, or one
 * holding the database's or the public schema's owner (or any public relation's) is a
 * maintenance login, whatever it was granted, and is refused.
 */
async function runtimeIdentity(client: Client) {
  const identity = await client.query<{ role: string; elevated: boolean }>(
    `SELECT current_user AS role,
       r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls
       OR pg_has_role(current_user,(SELECT datdba FROM pg_database WHERE datname=current_database()),'MEMBER')
       OR pg_has_role(current_user,(SELECT nspowner FROM pg_namespace WHERE nspname='public'),'MEMBER')
       OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace
                  AND pg_has_role(current_user,c.relowner,'MEMBER')) AS elevated
     FROM pg_roles r WHERE r.rolname=current_user`,
  )
  const row = identity.rows[0]
  if (!row || row.elevated || !RUNTIME_ROLE.test(row.role)) {
    throw new Error('effects_runner_role_refused')
  }
  return row.role
}

/**
 * What provisioning grants the runner and apply logins (`grantManual`'s plan), which the preflight
 * requires, so a grant added there is checked here. Each holds a privilege the other lacks.
 */
export const RUNTIME_PRIVILEGES = {
  runner: requiredPrivileges(manualGrantPlan('runner')),
  apply: requiredPrivileges(manualGrantPlan('apply')),
}

/**
 * Whether the login holds its purpose's runtime grants. The scheduler's DBOS system schema is
 * created by its first start, which needs CREATE on the database. Once it exists, every start
 * reads and updates its tables (`workflow_status` among them). A schema without DBOS's version table
 * (`dbos_migrations`), precreated empty or left by an interrupted first start, is migrated from the
 * start, which needs CREATE on it. Otherwise the login needs what DBOS's own
 * `getDbosSchemaPermissionsSql` grants a non-owner: USAGE on the schema, read and write on every
 * table, its sequences and its functions.
 */
async function holdsRuntimeGrants(client: Client, purpose: 'runner' | 'apply' | 'scheduler') {
  if (purpose === 'scheduler') {
    // TODO(#683): an unmigrated dbos schema needs CREATE on the database for DBOS's first migration, not only on the schema.
    const scheduler = await client.query<{ ok: boolean }>(
      `SELECT CASE WHEN to_regnamespace('dbos') IS NULL
         THEN has_database_privilege(current_database(),'CREATE')
         ELSE has_schema_privilege('dbos','USAGE')
           -- Without its version table DBOS migrates the schema from the start, creating tables.
           AND (to_regclass('dbos.dbos_migrations') IS NOT NULL OR has_schema_privilege('dbos','CREATE'))
           AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace=to_regnamespace('dbos')
             AND c.relkind IN ('r','p') AND NOT (has_table_privilege(c.oid,'SELECT')
               AND has_table_privilege(c.oid,'INSERT') AND has_table_privilege(c.oid,'UPDATE')
               AND has_table_privilege(c.oid,'DELETE')))
           AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace=to_regnamespace('dbos')
             AND c.relkind IN ('v','m') AND NOT has_table_privilege(c.oid,'SELECT'))
           AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace=to_regnamespace('dbos')
             AND c.relkind='S'
             -- AND doesn't order its operands; only a sequence may reach this check.
             AND NOT CASE WHEN c.relkind='S' THEN has_sequence_privilege(c.oid,'USAGE') ELSE true END)
           AND NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace=to_regnamespace('dbos')
             AND NOT has_function_privilege(p.oid,'EXECUTE')) END AS ok`,
    )
    return scheduler.rows[0].ok
  }
  // TODO(#682): checks qualified public names, so a login whose search_path omits public passes.
  const required = RUNTIME_PRIVILEGES[purpose]
  // A statement provisioning skips until a migration creates its relation is skipped here too.
  const held = await client.query<{ ok: boolean }>(
    `SELECT coalesce(bool_and(CASE
       WHEN g.if_relation IS NOT NULL AND to_regclass('public.'||g.if_relation) IS NULL THEN true
       WHEN g.kind='schema' THEN has_schema_privilege(g.object,g.privilege)
       WHEN g.kind='sequence' THEN has_sequence_privilege('public.'||g.object,g.privilege)
       WHEN g.attribute IS NULL THEN has_table_privilege('public.'||g.object,g.privilege)
       ELSE has_column_privilege('public.'||g.object,g.attribute,g.privilege) END),true) AS ok
     FROM unnest($1::text[],$2::text[],$3::text[],$4::text[],$5::text[])
       AS g(kind,object,attribute,privilege,if_relation)`,
    [
      required.map((g) => g.on),
      required.map((g) => g.object),
      required.map((g) => g.column),
      required.map((g) => g.privilege),
      required.map((g) => g.ifRelation),
    ],
  )
  return held.rows[0].ok
}

/**
 * The provisioned directory both configurations go to: an existing directory outside every gate,
 * since a writer reads every file in its `witnesses/` as a witness. Gates are the claim locations
 * registered for any target, this runner's gate, and any directory holding an activation or a
 * witness journal, here or above.
 */
async function requireConfigDirectory(pool: Pool, input: EffectsActivationInput, gate: string) {
  const refused = new Error('effects_runner_configuration_directory_refused')
  const dir = await realpath(input.configDir ?? dirname(input.runnerConfigPath)).catch(() => null)
  if (!dir || !(await lstat(dir)).isDirectory()) {
    throw refused
  }

  // A case-insensitive or normalising volume can make two spellings one directory.
  const spelling = (path: string) => path.normalize('NFC').toLowerCase()

  const claims = await pool.query<{ claim_root: string }>(
    'SELECT claim_root FROM executor_target_claim',
  )
  const gates = [gate, ...claims.rows.map((row) => row.claim_root)].map(spelling)

  const inside = (root: string) => spelling(dir) === root || spelling(dir).startsWith(root + sep)

  if (gates.some(inside)) {
    throw refused
  }

  const present = (path: string) =>
    lstat(path).then(
      () => true,
      () => false,
    )

  for (let at = dir; ; at = dirname(at)) {
    if ((await present(join(at, 'activation.json'))) || (await present(join(at, 'witnesses')))) {
      throw refused
    }
    if (dirname(at) === at) {
      return dir
    }
  }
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
  // The configured spelling is the one the `/3` writer will open, so it must pass the writer's rule.
  await requireGateRoot(gateRoot).catch(() => {
    throw mismatch
  })
  const gate = await realpath(gateRoot)
  // The location comes from the trusted bind or the earlier writer, never from this command: a
  // binding the command made could name a copy while the earlier writer still drains elsewhere.
  const bound = await boundClaimRoot(pool, deployment.target_id)
  if (!bound) {
    throw new Error('claim_location_unbound')
  }
  if (bound !== gate) {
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
  // Publication renames and links inside the gate, the writer claims it with a `writer/` entry
  // there, and writes each witness in `witnesses/` before its send.
  // TODO(#681): writability doesn't prove the gate's filesystem allows the hard links publication makes.
  for (const directory of [gate, join(gate, 'witnesses')]) {
    await access(directory, constants.W_OK | constants.X_OK).catch(() => {
      throw new Error('effects_gate_not_writable')
    })
  }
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
 * Writes each configuration not yet there, whole or not at all, and returns the paths written. One
 * already there must hold the same configuration as the runner reads it, so a rerun finds it
 * unchanged and an operator's other file is never replaced.
 */
async function writeConfigs(
  outputs: { stage: string; verify: string },
  configs: ReturnType<typeof runnerConfigs>,
) {
  const planned = [
    [outputs.stage, JSON.stringify(configs.stage)],
    [outputs.verify, JSON.stringify(configs.verify)],
  ] as const
  // The exact bytes to write, through the runner's own limits, so it can read what is written.
  for (const [, bytes] of planned) {
    try {
      parseRunnerConfig(bytes)
    } catch {
      throw new Error('effects_runner_configuration_invalid')
    }
  }
  const written: string[] = []
  for (const [path, bytes] of planned) {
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
    if (present) {
      // Read as the runner reads it (a regular private file), so an entry it would refuse is refused now.
      const existing = await readRunnerConfig(path)
      if (canonical(existing) !== canonical(strictJson(bytes))) {
        throw new Error('effects_runner_configuration_conflict')
      }
      continue
    }
    // TODO(#679): writes through the pathname resolved in preflight, which a concurrent symlink swap can redirect.
    await publishExclusive(path, bytes).catch(async (error: { code?: string }) => {
      // Leave nothing half done: the other configuration, if written, goes too.
      for (const done of written) {
        await unlink(done).catch(() => undefined)
      }
      if (error.code === 'EROFS' || error.code === 'EACCES' || error.code === 'EPERM') {
        throw new Error('effects_runner_configuration_unwritable')
      }
      throw error
    })
    written.push(path)
  }
  return written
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
