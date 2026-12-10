import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { boundClaimRoot } from '#/execution/cutover-policy.ts'
import { CAPABILITY_GATES } from '#/execution/effects/effects-capability.ts'
import {
  DESIGNATED_EFFECTS_BUILD,
  DESIGNATED_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { loadDesignation, type Designation } from '#/execution/designation.ts'
import { durableExclusive } from '#/execution/ownership.ts'
import { id } from '#/execution/plan.ts'
import {
  readApiVersion,
  readCurrentUser,
  readRoles,
  type InventoryUser,
  type RoleMap,
} from '#/execution/server-identity.ts'
import {
  inventoryTransport,
  isDesignatedOrigin,
  LOCAL_DESIGNATED_ORIGIN,
} from '#/inventory/transport.ts'

/** The writer's InvenTree rulesets (D2): parts and parameters, stock, locations, companies. */
const REQUIRED_ROLES: readonly (readonly [string, string])[] = [
  ['part', 'add'],
  ['part', 'change'],
  ['stock', 'add'],
  ['stock', 'change'],
  ['stock_location', 'add'],
  ['stock_location', 'change'],
  ['purchase_order', 'add'],
  ['purchase_order', 'change'],
  ['part_category', 'view'],
]
const DESIGNATED_CONTINUITY = 'designated-inventree-1'
const MAX_LABEL_CHARACTERS = 100

export type DesignationRefusalCode =
  | 'designation_origin_refused'
  | 'designation_not_confirmed'
  | 'designation_label_invalid'
  | 'designation_target_unknown'
  | 'designation_target_refused'
  | 'designation_exists'
  | 'designation_version_unsupported'
  | 'designation_writer_not_separate'
  | 'designation_permission_missing'
  | 'designation_server_unreadable'
  | 'designation_gate_refused'

/** Carries only a fixed code and, for a missing permission, the ruleset names: never a token. */
export class DesignationRefusal extends Error {
  readonly code: DesignationRefusalCode
  readonly missing: readonly string[]

  constructor(code: DesignationRefusalCode, missing: readonly string[] = []) {
    super(code)
    this.code = code
    this.missing = missing
  }
}

export interface DesignationInput {
  targetId: string
  origin: string
  /** The origin retyped by the operator; required for anything but the local stack. */
  confirmOrigin?: string
  label: string
  /** A private directory for this deployment's activation and witnesses. */
  gateRoot: string
  writerToken: string
  readerToken: string
}

export interface DesignationResult {
  outcome: 'designated' | 'activation_completed'
  deploymentId: string
  origin: string
  writerUsername: string
  apiVersion: number
}

interface ServerFacts {
  apiVersion: number
  writer: InventoryUser
}

/**
 * Designates an InvenTree server as writable for one target: checks it with identity reads only,
 * creates the empty private gate, records the deployment, designation and gate location in one
 * transaction, and writes `activation.json` last. A crash before that leaves a deployment that
 * cannot write; designating again with the same server, writer and gate finishes it.
 */
export async function designate(
  pool: Pool,
  input: DesignationInput,
  send?: typeof fetch,
): Promise<DesignationResult> {
  requireRequest(input)
  const prior = await priorDesignation(pool, input)
  const facts = await checkServer(input, send)
  if (prior) {
    await requireSameDesignation(pool, prior, input, facts)
    await writeActivation(pool, resolve(input.gateRoot), prior)
    return result('activation_completed', prior)
  }
  const gateRoot = await prepareGate(input.gateRoot)
  const designation = await recordDesignation(pool, input, facts, gateRoot)
  await writeActivation(pool, gateRoot, designation)
  return result('designated', designation)
}

function requireRequest(input: DesignationInput) {
  id(input.targetId)
  if (!isDesignatedOrigin(input.origin)) {
    throw new DesignationRefusal('designation_origin_refused')
  }
  const external = input.origin !== LOCAL_DESIGNATED_ORIGIN
  if (external && input.confirmOrigin !== input.origin) {
    throw new DesignationRefusal('designation_not_confirmed')
  }
  const label = input.label
  const validLabel =
    typeof label === 'string' &&
    label.trim() === label &&
    label.length >= 1 &&
    [...label].length <= MAX_LABEL_CHARACTERS &&
    !/[\p{Cc}]/u.test(label)
  if (!validLabel) {
    throw new DesignationRefusal('designation_label_invalid')
  }
}

/**
 * A designation already recorded for the target, refused unless its gate was never activated.
 * Without one, the target must be designatable: not an owned fake's, with no deployment.
 */
async function priorDesignation(pool: Pool, input: DesignationInput) {
  const target = await pool.query<{
    profile: string
    deployment_id: string | null
    deployed: boolean
  }>(
    `SELECT t.profile, g.deployment_id,
            EXISTS (SELECT 1 FROM executor_deployment d WHERE d.target_id = t.id) AS deployed
     FROM target t LEFT JOIN deployment_designation g ON g.target_id = t.id
     WHERE t.id = $1`,
    [input.targetId],
  )
  const row = target.rows[0]
  if (!row) {
    throw new DesignationRefusal('designation_target_unknown')
  }
  if (!row.deployment_id) {
    requireDesignatable(row)
    return null
  }
  if (await activationExists(input.gateRoot)) {
    throw new DesignationRefusal('designation_exists')
  }
  return loadDesignation(pool, row.deployment_id)
}

/** An owned fake's target, or one already writing through a deployment, is never designated. */
function requireDesignatable(target: { profile: string; deployed: boolean } | undefined) {
  if (!target || target.profile === 'owned-disposable' || target.deployed) {
    throw new DesignationRefusal('designation_target_refused')
  }
}

async function activationExists(gateRoot: string) {
  try {
    await lstat(join(resolve(gateRoot), 'activation.json'))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw new DesignationRefusal('designation_gate_refused')
  }
}

/** Identity reads only. The version is read first and alone, so an unsupported server gets no other request. */
async function checkServer(input: DesignationInput, send?: typeof fetch): Promise<ServerFacts> {
  const binding = { targetId: input.targetId, contextId: input.targetId }

  const readsAs = (credential: string) =>
    inventoryTransport(
      {
        ...binding,
        kind: 'protected-read-only',
        origin: input.origin,
        protectedOrigins: [input.origin],
        credential,
      },
      send,
    )

  const writerReads = readsAs(input.writerToken)
  const apiVersion = await unlessUnreadable(() => readApiVersion(writerReads, binding))
  const supported: readonly number[] = CAPABILITY_GATES[DESIGNATED_EFFECTS_CAPABILITY].apiVersions
  if (!supported.includes(apiVersion)) {
    throw new DesignationRefusal('designation_version_unsupported')
  }
  const writer = await unlessUnreadable(() => readCurrentUser(writerReads, binding))
  const reader = await unlessUnreadable(() => readCurrentUser(readsAs(input.readerToken), binding))
  if (reader.userId === writer.userId) {
    throw new DesignationRefusal('designation_writer_not_separate')
  }
  const roles = await unlessUnreadable(() => readRoles(writerReads, binding))
  const missing = missingRoles(roles)
  if (missing.length) {
    throw new DesignationRefusal('designation_permission_missing', missing)
  }
  return { apiVersion, writer }
}

async function unlessUnreadable<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch {
    // The cause may name the server's reply; only the fixed code leaves this module.
    throw new DesignationRefusal('designation_server_unreadable')
  }
}

function missingRoles(roles: RoleMap) {
  return REQUIRED_ROLES.filter(([ruleset, permission]) => !roles.get(ruleset)?.has(permission)).map(
    ([ruleset, permission]) => `${ruleset}.${permission}`,
  )
}

/**
 * Finishing an unactivated designation needs the same server, label, writer and gate. The gate is
 * compared with the location the designation bound, so a second activation can't appear elsewhere.
 */
async function requireSameDesignation(
  pool: Pool,
  prior: Designation,
  input: DesignationInput,
  facts: ServerFacts,
) {
  const sameServerAndWriter =
    prior.origin === input.origin &&
    prior.label === input.label &&
    prior.writerUserId === facts.writer.userId &&
    prior.writerUsername === facts.writer.username
  const gateRoot = await realpath(input.gateRoot).catch(() => null)
  const sameGate = gateRoot !== null && (await boundClaimRoot(pool, prior.targetId)) === gateRoot
  if (!sameServerAndWriter || !sameGate) {
    throw new DesignationRefusal('designation_exists')
  }
}

/**
 * One transaction: the target becomes designated, with its deployment, designation and the gate
 * its writers must use (which the first writer would otherwise bind).
 */
async function recordDesignation(
  pool: Pool,
  input: DesignationInput,
  facts: ServerFacts,
  gateRoot: string,
): Promise<Designation> {
  return transaction(pool, async (client) => {
    const locked = await client.query<{
      profile: string
      current_context_id: string | null
      deployed: boolean
      designated: boolean
    }>(
      `SELECT profile, current_context_id,
              EXISTS (SELECT 1 FROM executor_deployment WHERE target_id = t.id) AS deployed,
              EXISTS (SELECT 1 FROM deployment_designation WHERE target_id = t.id) AS designated
       FROM target t WHERE id = $1 FOR UPDATE`,
      [input.targetId],
    )
    const target = locked.rows[0]
    if (target?.designated) {
      throw new DesignationRefusal('designation_exists')
    }
    requireDesignatable(target)
    if (!target.current_context_id) {
      throw new DesignationRefusal('designation_target_refused')
    }
    const designation: Designation = {
      deploymentId: randomUUID(),
      targetId: input.targetId,
      contextId: target.current_context_id,
      origin: input.origin,
      capability: DESIGNATED_EFFECTS_CAPABILITY,
      kind: input.origin === LOCAL_DESIGNATED_ORIGIN ? 'local' : 'external',
      label: input.label,
      writerUsername: facts.writer.username,
      writerUserId: facts.writer.userId,
      apiVersion: facts.apiVersion,
    }
    await client.query(`UPDATE target SET profile = 'designated-inventree' WHERE id = $1`, [
      input.targetId,
    ])
    await client.query(
      `INSERT INTO executor_deployment(
         id, epoch, target_id, context_id, origin, continuity, build, capability
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        designation.deploymentId,
        randomUUID(),
        designation.targetId,
        designation.contextId,
        designation.origin,
        DESIGNATED_CONTINUITY,
        DESIGNATED_EFFECTS_BUILD,
        designation.capability,
      ],
    )
    await client.query(
      `INSERT INTO deployment_designation(
         deployment_id, target_id, context_id, kind, label, writer_username, writer_user_id, api_version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        designation.deploymentId,
        designation.targetId,
        designation.contextId,
        designation.kind,
        designation.label,
        designation.writerUsername,
        designation.writerUserId,
        designation.apiVersion,
      ],
    )
    await client.query('INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2)', [
      designation.targetId,
      gateRoot,
    ])
    return designation
  })
}

function result(
  outcome: DesignationResult['outcome'],
  designation: Designation,
): DesignationResult {
  return {
    outcome,
    deploymentId: designation.deploymentId,
    origin: designation.origin,
    writerUsername: designation.writerUsername,
    apiVersion: designation.apiVersion,
  }
}

/** Creates a private directory, or accepts an existing one only when it is private and ours. */
async function privateDirectory(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true })
  const stat = await lstat(path)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  ) {
    throw new Error('designation_gate_not_private')
  }
}

/** The empty private gate and its `witnesses/`, which grant nothing until activation is written. */
async function prepareGate(gateRoot: string) {
  try {
    await privateDirectory(resolve(gateRoot))
    await privateDirectory(join(resolve(gateRoot), 'witnesses'))
    return await realpath(gateRoot)
  } catch {
    throw new DesignationRefusal('designation_gate_refused')
  }
}

async function deploymentRow(pool: Pool, deploymentId: string) {
  const rows = await pool.query<{ epoch: string; continuity: string; build: string }>(
    'SELECT epoch, continuity, build FROM executor_deployment WHERE id = $1',
    [deploymentId],
  )
  return rows.rows[0]
}

/** The activation the runner's gate checks before each write, written last and exclusively. */
async function writeActivation(pool: Pool, gateRoot: string, designation: Designation) {
  const deployment = await deploymentRow(pool, designation.deploymentId)
  const root = await prepareGate(gateRoot)
  try {
    await durableExclusive(
      join(root, 'activation.json'),
      canonical({
        enabled: true,
        deploymentId: designation.deploymentId,
        epoch: deployment.epoch,
        targetId: designation.targetId,
        contextId: designation.contextId,
        origin: designation.origin,
        continuity: deployment.continuity,
        build: deployment.build,
        capability: designation.capability,
        targetClass: 'designated',
      }),
    )
  } catch {
    throw new DesignationRefusal('designation_gate_refused')
  }
}
