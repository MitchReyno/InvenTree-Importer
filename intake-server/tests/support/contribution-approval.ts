import { randomUUID } from 'node:crypto'
import { canonical } from '@invimport/contracts/json'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import {
  CAPABILITY,
  contributionBarcode,
  encodePlan,
  EXECUTOR_BUILD,
  stockBytes,
  type StockOperation,
} from '#/execution/plan.ts'

export interface ContributionApproval {
  actorId: string
  contextId: string
  /** The stock item the run made for the lot, when it made one. */
  stockPk?: string
}

/**
 * An approved run of the lot's original contribution, as reserving one retains it, whoever
 * approved it and whatever target context it was approved under. Returns the run's ID.
 */
export async function approveContribution(
  pool: Pool,
  targetId: string,
  lotId: string,
  { actorId, contextId, stockPk }: ContributionApproval,
) {
  const [approval, preparation, run, command] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ]
  await transaction(pool, async (client) => {
    // The actor and context may be ones this database has never seen.
    await client.query('SET LOCAL session_replication_role = replica')
    const lot = (
      await client.query<{ batch_id: string; source_id: string; contribution_key: string }>(
        'SELECT batch_id,source_id,contribution_key FROM capture_lot WHERE id=$1',
        [lotId],
      )
    ).rows[0]!
    await client.query(
      `INSERT INTO executor_deployment(id,epoch,target_id,context_id,origin,continuity,build,capability)
       VALUES($1,$2,$3,$4,'http://127.0.0.1:1','seeded',$5,$6) ON CONFLICT DO NOTHING`,
      [randomUUID(), randomUUID(), targetId, contextId, EXECUTOR_BUILD, CAPABILITY],
    )
    const deployment = (
      await client.query<{ id: string; epoch: string; continuity: string }>(
        'SELECT id,epoch,continuity FROM executor_deployment WHERE target_id=$1',
        [targetId],
      )
    ).rows[0]!
    const originalKey = randomUUID()
    const operation: StockOperation = {
      operationKey: randomUUID(),
      contributionKey: lot.contribution_key,
      part: '29',
      location: null,
      quantity: '1',
      barcode: contributionBarcode(originalKey, lot.contribution_key),
    }
    const plan = encodePlan({
      version: 'bench-stock-plan/1',
      deploymentId: deployment.id,
      targetId,
      contextId,
      epoch: deployment.epoch,
      build: EXECUTOR_BUILD,
      continuity: deployment.continuity,
      capability: CAPABILITY,
      sourceId: lot.source_id,
      originalSourceKey: originalKey,
      operations: [operation],
    })
    const empty = Buffer.from('{}')
    await client.query(
      `INSERT INTO manual_preparation(id,batch_id,prepare_command_id,actor_id,target_revision,
         plan_bytes,plan_digest,review_bytes,review_digest,dependency_bytes,dependency_digest,preview_bytes)
       VALUES($1,$2,$3,$4,1,$5,$6,$5,$6,$5,$6,$5)`,
      [preparation, lot.batch_id, randomUUID(), actorId, empty, sha256(empty)],
    )
    // Approved, so Changes doesn't list it as a preparation to approve.
    await client.query(
      `INSERT INTO manual_approval(id,batch_id,preparation_id,actor_id,round_number)
       SELECT $1,$2,$3,$4,count(*)+90 FROM manual_approval WHERE batch_id=$2`,
      [approval, lot.batch_id, preparation, actorId],
    )
    await client.query(
      `INSERT INTO executor_approval(id,preparation_id,actor_id,deployment_id,target_id,context_id,
         source_id,original_key,plan_bytes,plan_digest)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        approval,
        preparation,
        actorId,
        deployment.id,
        targetId,
        contextId,
        lot.source_id,
        originalKey,
        plan.bytes,
        plan.digest,
      ],
    )
    const payload = Buffer.from(
      canonical({ runId: run, approvalId: approval, planDigest: plan.digest.toString('hex') }),
    )
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,
         queue_name,payload_bytes,payload_digest)
       VALUES($1,$2,$3,$4,'apply',$5,$6,'bench-apply',$7,$8)`,
      [
        command,
        actorId,
        targetId,
        contextId,
        EXECUTOR_BUILD,
        `stock:${run}`,
        payload,
        sha256(payload),
      ],
    )
    await client.query(
      'INSERT INTO executor_run(id,approval_id,command_id,target_id,original_key) VALUES($1,$2,$3,$4,$5)',
      [run, approval, command, targetId, originalKey],
    )
    const request = stockBytes(operation)
    await client.query(
      `INSERT INTO executor_operation(run_id,operation_key,target_id,original_key,contribution_key,
         request_bytes,request_digest) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        run,
        operation.operationKey,
        targetId,
        originalKey,
        lot.contribution_key,
        request,
        sha256(request),
      ],
    )
    if (stockPk) {
      const intent = randomUUID()
      await client.query(
        `INSERT INTO executor_intent(id,run_id,operation_key,attempt,kind,request_bytes,request_digest)
         VALUES($1,$2,$3,1,'create_stock',$4,$5)`,
        [intent, run, operation.operationKey, request, sha256(request)],
      )
      await client.query(
        `INSERT INTO executor_effect(intent_id,run_id,operation_key,certainty,remote_pk)
         VALUES($1,$2,$3,'confirmed',$4)`,
        [intent, run, operation.operationKey, stockPk],
      )
    }
  })
  return run
}
