import type { Pool, PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { targets } from '#/db/schema.ts'
import { deploymentDesignations, executorDeployments } from './schema.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { Designation } from './designation.service.ts'

export interface DeploymentRow {
  id: string
  epoch: string
  target_id: string
  context_id: string
  origin: string
  continuity: string
  build: string
  capability: string
}

export function selectDeploymentBinding(
  client: Pick<PoolClient, 'query'>,
  plan: Pick<ExecutablePlan, 'deploymentId'>,
) {
  return client.query(
    `SELECT d.*, t.current_context_id,t.profile FROM executor_deployment d JOIN target t ON t.id=d.target_id WHERE d.id=$1`,
    [plan.deploymentId],
  )
}

export function selectDeploymentCapability(
  client: PoolClient,
  plan: Pick<ExecutablePlan, 'deploymentId'>,
) {
  return client.query<{ capability: string }>(
    'SELECT capability FROM executor_deployment WHERE id=$1',
    [plan.deploymentId],
  )
}

export function selectDeploymentWithTarget(
  client: PoolClient,
  input: { deploymentId: string; targetId: string; contextId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: executorDeployments.id,
        epoch: executorDeployments.epoch,
        target_id: executorDeployments.targetId,
        context_id: executorDeployments.contextId,
        origin: executorDeployments.origin,
        continuity: executorDeployments.continuity,
        build: executorDeployments.build,
        capability: executorDeployments.capability,
        revision: targets.revision,
        current_context_id: targets.currentContextId,
        profile: targets.profile,
      })
      .from(executorDeployments)
      .innerJoin(targets, eq(targets.id, executorDeployments.targetId))
      .where(
        and(
          eq(executorDeployments.id, input.deploymentId),
          eq(executorDeployments.targetId, input.targetId),
          eq(executorDeployments.contextId, input.contextId),
        ),
      ),
  )
}

export function selectDeploymentOrigin(
  pool: Pool,
  authority: { plan: Pick<ExecutablePlan, 'deploymentId'> },
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ origin: executorDeployments.origin })
      .from(executorDeployments)
      .where(eq(executorDeployments.id, authority.plan.deploymentId)),
  )
}

export function selectDesignation(client: Pool | PoolClient, deploymentId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        deploymentId: deploymentDesignations.deploymentId,
        targetId: deploymentDesignations.targetId,
        contextId: deploymentDesignations.contextId,
        origin: executorDeployments.origin,
        capability: executorDeployments.capability,
        kind: deploymentDesignations.kind,
        label: deploymentDesignations.label,
        writerUsername: deploymentDesignations.writerUsername,
        writerUserId: deploymentDesignations.writerUserId,
        apiVersion: deploymentDesignations.apiVersion,
      })
      .from(deploymentDesignations)
      .innerJoin(
        executorDeployments,
        eq(executorDeployments.id, deploymentDesignations.deploymentId),
      )
      .where(eq(deploymentDesignations.deploymentId, deploymentId)),
  )
}

export function selectRunnerDeployment(
  client: PoolClient,
  input: { runner: { deploymentId: string } },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(executorDeployments)
      .where(eq(executorDeployments.id, input.runner.deploymentId)),
  )
}

export function selectCutoverDeployment(client: PoolClient, input: { deploymentId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(executorDeployments)
      .where(eq(executorDeployments.id, input.deploymentId)),
  )
}

export function selectOtherListenerDeployment(
  client: PoolClient,
  input: { targetId: string },
  deployment: { origin: string },
  build: string,
) {
  return client.query(
    `SELECT 1 FROM executor_deployment
     WHERE target_id=$1 AND build<>$2
       AND public.executor_origin_listener(origin)<>public.executor_origin_listener($3)
     LIMIT 1`,
    [input.targetId, build, deployment.origin],
  )
}

/** Whether two origins reach the same inventory listener. */
export function selectSameOriginListener(pool: Pick<Pool, 'query'>, origin: string, other: string) {
  return pool.query<{ same: boolean }>(
    'SELECT public.executor_origin_listener($1)=public.executor_origin_listener($2) AS same',
    [origin, other],
  )
}

export function selectRetainedDeployment(pool: Pick<Pool, 'query'>, deploymentId: string) {
  return pool.query('SELECT 1 FROM executor_retained_deployment WHERE deployment_id=$1', [
    deploymentId,
  ])
}

export function selectTargetRetainedDeployment(client: Pick<Pool, 'query'>, targetId: string) {
  return client.query(
    `SELECT 1 FROM executor_retained_deployment r
     JOIN executor_deployment d ON d.id=r.deployment_id WHERE d.target_id=$1`,
    [targetId],
  )
}

export function selectDesignatedDeployment(pool: Pool, targetId: string) {
  return pool.query<{ deployment_id: string }>(
    'SELECT deployment_id FROM deployment_designation WHERE target_id=$1',
    [targetId],
  )
}

export function selectRetainedRunnerTarget(
  pool: Pool,
  state: { runnerConfig: { deploymentId: string } },
) {
  return pool.query<{ target_id: string }>(
    `SELECT d.target_id FROM executor_deployment d
     JOIN executor_retained_deployment r ON r.deployment_id=d.id WHERE d.id=$1`,
    [state.runnerConfig.deploymentId],
  )
}

export function selectTargetDeployment(
  client: Pool | PoolClient,
  deploymentId: string,
  targetId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorDeployments.id })
      .from(executorDeployments)
      .where(
        and(eq(executorDeployments.id, deploymentId), eq(executorDeployments.targetId, targetId)),
      ),
  )
}

export function insertDesignatedDeployment(
  client: PoolClient,
  designation: Designation,
  row: { epoch: string; continuity: string; build: string },
) {
  return client.query(
    `INSERT INTO executor_deployment(
         id, epoch, target_id, context_id, origin, continuity, build, capability
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      designation.deploymentId,
      row.epoch,
      designation.targetId,
      designation.contextId,
      designation.origin,
      row.continuity,
      row.build,
      designation.capability,
    ],
  )
}

export function insertDeploymentDesignation(client: PoolClient, designation: Designation) {
  return client.query(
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
}

export function selectDeploymentContinuity(pool: Pool, deploymentId: string) {
  return pool.query<{ epoch: string; continuity: string; build: string }>(
    'SELECT epoch, continuity, build FROM executor_deployment WHERE id = $1',
    [deploymentId],
  )
}

export function selectEarlierDeployment(pool: Pool, earlier: { deploymentId: string }) {
  return pool.query<DeploymentRow>('SELECT * FROM executor_deployment WHERE id=$1', [
    earlier.deploymentId,
  ])
}

export function selectRecordedDeployment(pool: Pool, cutover: { deploymentId: string }) {
  return pool.query<DeploymentRow>('SELECT * FROM executor_deployment WHERE id=$1', [
    cutover.deploymentId,
  ])
}

export function insertStageDeployment(
  client: PoolClient,
  deployment: DeploymentRow,
  stage: { id: string; epoch: string; origin: string },
  row: { build: string; capability: string },
) {
  return client.query(
    `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      stage.id,
      stage.epoch,
      deployment.target_id,
      deployment.context_id,
      stage.origin,
      deployment.continuity,
      row.build,
      row.capability,
    ],
  )
}

export function selectRetainedConfigDeployment(pool: Pool, config: { deploymentId: string }) {
  return pool.query('SELECT 1 FROM executor_retained_deployment WHERE deployment_id=$1', [
    config.deploymentId,
  ])
}

export function selectDeploymentBuild(pool: Pool, config: { deploymentId: string }) {
  return pool.query<{ target_id: string; build: string }>(
    'SELECT target_id,build FROM executor_deployment WHERE id=$1',
    [config.deploymentId],
  )
}
