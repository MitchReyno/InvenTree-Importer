import type { Pool } from 'pg'
import type { HandRecordCommandDto } from '@invimport/contracts'
import { fail } from '#/capture/model.ts'
import { idempotent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import type { ManualConfig } from './authority.service.ts'
import { lockRunDispatchDecision } from './dispatches.repository.ts'
import { publishManualRun } from './events.service.ts'
import { insertHandRecord, selectLatestHandRecords } from './hand-records.repository.ts'
import { manualRunSnapshot } from './runs.service.ts'

export interface HandRecordRequest {
  runId: string
  key: string
  input: HandRecordCommandDto
}

/**
 * Keeps the operator's word that a step no round can send was done in InvenTree, or needs nothing
 * done, or takes that back. It asks InvenTree nothing and changes nothing a round prepares or sends.
 */
export function recordByHand(
  pool: Pool,
  config: ManualConfig,
  { runId, key, input }: HandRecordRequest,
) {
  const { effect_key: changeKey, answer } = input
  return transaction(pool, (client) =>
    idempotent(
      client,
      {
        actorId: config.actorId,
        action: 'manual_record_by_hand',
        resourceKey: `${config.targetId}:${config.targetContextId}:${runId}`,
        key,
      },
      input,
      async () => {
        await lockRunDispatchDecision(client, runId)
        const run = await manualRunSnapshot(client, config, runId)
        if (run.revision !== input.expected_run_revision) {
          fail('revision_conflict', 412)
        }
        const step = run.supported_effects?.find(({ operation_key: id }) => id === changeKey)
        if (answer === null && !step?.hand_record) {
          fail('hand_record_not_found', 409)
        }
        if (answer !== null && !step?.hand_answers?.includes(answer)) {
          fail('hand_answer_not_offered', 409)
        }
        const [latest] = (await selectLatestHandRecords(client, runId, [changeKey])).rows
        await insertHandRecord(client, {
          runId,
          actorId: config.actorId,
          change_key: changeKey,
          sequence: String(BigInt(latest?.sequence ?? 0) + 1n),
          answer,
        })
        await publishManualRun(client, runId)
        return {
          run_id: runId,
          approval_id: run.approval_id,
          preparation_id: run.preparation_id,
        }
      },
    ),
  )
}
