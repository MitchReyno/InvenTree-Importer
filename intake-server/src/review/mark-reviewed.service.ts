import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import type { ManualScopeDto } from '@invimport/contracts'

import { fail } from '#/capture/model.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'

import type { ManualConfig } from './authority.service.ts'
import { insertReview } from './reviews.repository.ts'
import { checkedSelection, commandScope, normalizedScope } from './selection.service.ts'

export async function markReviewed(
  pool: Pool,
  config: ManualConfig,
  batchId: string,
  key: string,
  input: ManualScopeDto,
) {
  return transaction(pool, (client) =>
    idempotent(
      client,
      commandScope(config, 'manual_review', batchId, key),
      normalizedScope(input),
      async () => {
        const selected = await checkedSelection(client, config, batchId, input)
        if (selected.issues.length) {
          fail(selected.issues[0].code, 409)
        }
        for (const subject of selected.material.subjects) {
          await insertReview(client, randomUUID(), batchId, subject, config)
        }
        const sequence = await appendEvent(client, selected.capture.streamId, 'manual_reviewed', {
          batch_id: batchId,
          selected_lot_ids: selected.material.selected,
        })
        return {
          reviewed_subject_ids: selected.material.subjects.map((value) => value.subjectId),
          cursor: { stream_id: selected.capture.streamId, sequence },
        }
      },
    ),
  )
}
