import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  boundClaimRoot,
  lockTarget,
  retainedDeployment,
  retainedDeploymentExists,
  writerClaimHeld,
} from './cutover-policy.ts'
import { ExternalGate, reconcileWitnesses } from './ownership.ts'
import { executorDeployments } from './schema.ts'
import { executorTransaction } from './transaction.ts'

/**
 * The trusted step that names a retained deployment's claim location, as a writer from before the
 * registration never records one. The runner named is the deployment's own, from its retained
 * configuration, and its gate must hold that deployment's activation and the witness of each
 * create it may have sent; the gate then becomes the target's claim location, where its writers
 * and the switch check the host claim. It reads the gate and never writes it.
 */
export async function bindEarlierClaimLocation(
  pool: Pool,
  input: { runner: { deploymentId: string; gateRoot: string }; earlierWriterExited?: boolean },
) {
  return executorTransaction(pool, async (client) => {
    const deployment = (
      await executeDatabaseQuery(
        queryDatabase(client)
          .select()
          .from(executorDeployments)
          .where(eq(executorDeployments.id, input.runner.deploymentId)),
      )
    )[0]
    // A deployment from after migration 0065 binds by its first write; it may be bound here first
    // only while its target has no retained deployment, whose own gate the bind must name.
    const bindable =
      deployment &&
      ((await retainedDeployment(client, deployment.id)) ||
        !(await retainedDeploymentExists(client, deployment.targetId)))
    if (!deployment || !bindable) {
      throw new Error('earlier_runner_configuration_mismatch')
    }
    await lockTarget(client, deployment.targetId)
    const activation = await new ExternalGate(input.runner.gateRoot).activation()
    const ownActivation =
      activation.deploymentId === deployment.id &&
      activation.epoch === deployment.epoch &&
      activation.targetId === deployment.targetId &&
      activation.contextId === deployment.contextId &&
      activation.origin === deployment.origin &&
      activation.continuity === deployment.continuity &&
      activation.build === deployment.build &&
      activation.capability === deployment.capability
    if (!ownActivation) {
      throw new Error('earlier_gate_activation_mismatch')
    }
    await requireGateWitnesses(client, deployment.id, input.runner.gateRoot, { inFlight: true })
    const claimRoot = await realpath(input.runner.gateRoot)
    const bound = await boundClaimRoot(client, deployment.targetId)
    if (bound) {
      if (bound !== claimRoot) {
        throw new Error('writer_claim_location_mismatch')
      }
      return { claimRoot }
    }
    // Nothing in the journal tells a copied gate from the one an earlier child still writes from,
    // even before its next intent, so the first bind needs the operator to confirm that writer has
    // exited; a claim held in the named gate says it hasn't.
    if (!input.earlierWriterExited) {
      throw new Error('earlier_writer_exit_unconfirmed')
    }
    if (await writerClaimHeld(input.runner.gateRoot)) {
      throw new Error('earlier_writer_still_claimed')
    }
    await client.query(
      `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
      [deployment.targetId, claimRoot],
    )
    if ((await boundClaimRoot(client, deployment.targetId)) !== claimRoot) {
      throw new Error('writer_claim_location_mismatch')
    }
    return { claimRoot }
  })
}

/**
 * Every create the deployment's writer sent has its witness in the gate, written there before the
 * send. With `inFlight`, so does every create with no result yet, which may still be in flight; a
 * create whose writer stopped between its intent and its witness then has none, so its gate fails
 * closed.
 */
export async function requireGateWitnesses(
  client: Pick<PoolClient, 'query'>,
  deploymentId: string,
  gateRoot: string,
  options: { inFlight: boolean },
) {
  // proven_not_sent never reached the send; a null outcome is a create with no result yet.
  const sentFilter = options.inFlight
    ? "x.outcome IS DISTINCT FROM 'proven_not_sent'"
    : "x.outcome IN ('response','transport_loss')"
  const sent = await client.query<{ id: string; request_digest: Buffer; plan_digest: Buffer }>(
    `SELECT i.id,i.request_digest,a.plan_digest FROM executor_intent i
       LEFT JOIN executor_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create_stock' AND ${sentFilter}
     UNION ALL
     SELECT i.id,i.request_digest,a.plan_digest FROM executor_attachment_intent i
       LEFT JOIN executor_attachment_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create_attachment' AND ${sentFilter}
     UNION ALL
     SELECT i.id,i.request_digest,a.plan_digest FROM executor_supported_intent i
       LEFT JOIN executor_supported_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create' AND ${sentFilter}`,
    [deploymentId],
  )
  for (const row of sent.rows) {
    const expected = canonical({
      intentId: row.id,
      deploymentId,
      requestDigest: row.request_digest.toString('hex'),
      planDigest: row.plan_digest.toString('hex'),
    })
    const actual = await readFile(join(gateRoot, 'witnesses', `${row.id}.json`), 'utf8').catch(
      () => null,
    )
    if (actual !== expected) {
      // TODO(#626): a pre-0065 writer that stopped between a create's intent and its witness leaves its real gate unbindable for good.
      throw new Error('earlier_gate_witness_missing')
    }
  }
  // And the journal as a whole is one the writer accepts.
  await reconcileWitnesses(client, gateRoot)
}
