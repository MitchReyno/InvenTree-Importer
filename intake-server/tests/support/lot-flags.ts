/** Raising flags and blocking questions as sessions do, and what Review's material then says. */
import { randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import { previewedCommands } from './previewed-commands.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { materializeWithMedia } from '#/review/media/media-material.service.ts'
import type { LotFlagsDto, RestructureDto } from '@invimport/contracts'

import { snapshotOf, type BatchHttp } from './batch-routes.ts'
import type { Batch } from './lot-pipeline.ts'

export const suggestion = (
  lotId: string,
  text = 'The photo shows two reels; consider splitting.',
) => ({
  kind: 'suggestion',
  lot_id: lotId,
  fields: ['identity'],
  text,
})

export const problem = (lotId: string, text = 'The new count is more than the reel can hold.') => ({
  ...suggestion(lotId, text),
  kind: 'problem',
  fields: ['quantity'],
})

const SESSION_ISSUES = ['question_unanswered', 'agent_problem_open']

/** The lot's blocking issues that sessions raise, as preparation and approval read them. */
export async function sessionIssues(batch: Batch, lotId: string) {
  const config = { ...batch.fixture.config, origin: '', credentialRef: '' } as ManualConfig
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  const read = await transaction(batch.fixture.api.pool, (client) =>
    materializeWithMedia(client, config, snapshot, [lotId], true),
  )
  return read.issues
    .filter((issue) => issue.lot_id === lotId && SESSION_ISSUES.includes(issue.code))
    .map((issue) => issue.code)
    .sort()
}

/** The batch's open flags as Review reads them. */
export async function shownFlags(batch: Batch) {
  const read = await batch.fixture.http(`/batches/${batch.batchId}/flags`)
  return (read.value as LotFlagsDto).flags
}

export function resolve(
  batch: Batch,
  flagId: string,
  body: object,
  key?: ReturnType<typeof randomUUID>,
) {
  return batch.fixture.http(`/batches/${batch.batchId}/flags/${flagId}/resolution`, body, key)
}

type ReviewConfig = Parameters<typeof previewedCommands>[1]

interface RestructuredBatch {
  fixture: BatchHttp & { db: Pick<Batch['fixture']['db'], 'pool'>; config: ReviewConfig }
  batchId: string
}

async function restructure(
  { fixture, batchId }: RestructuredBatch,
  change: RestructureDto['change'],
) {
  const { revision } = await snapshotOf(fixture, batchId)
  return previewedCommands(fixture.db.pool, fixture.config).restructure(batchId, randomUUID(), {
    expected_revision: revision,
    change,
  })
}

/** The operator splits the lot in two, which retires it. */
export function splitLot(batch: RestructuredBatch, lotId: string) {
  return restructure(batch, {
    kind: 'split_lot',
    lot_id: lotId,
    children: [
      { label: 'Half one', quantity: '1' },
      { label: 'Half two', quantity: '1' },
    ],
  })
}

/** The operator merges the lots into one labelled `Merged`, which retires them. */
export function mergeLots(batch: RestructuredBatch, lotIds: string[], partSubjectId: string) {
  return restructure(batch, {
    kind: 'merge_lots',
    lot_ids: lotIds,
    label: 'Merged',
    quantity: '2',
    part_subject_id: partSubjectId,
    confirm_same_physical_contribution: true,
  })
}
