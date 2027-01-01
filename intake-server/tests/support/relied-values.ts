/** A Research session that publishes from its lot's values, and the `value` items sessions were told. */
import assert from 'node:assert/strict'
import {
  valueRef,
  type BriefEntryDto,
  type RecordValue,
  type ReliedField,
  type RevisionChangeDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { valuesInForce } from '#/processing/lot-values.service.ts'

import {
  acknowledgeInbox,
  researchOutput,
  result,
  revisions,
  stageJob,
  tools,
} from './stage-outputs.ts'
import { running, inputOf } from './stage-sessions.ts'
import type { Batch } from './lot-pipeline.ts'

export type ValueChange = Extract<RevisionChangeDto, { kind: 'value' }>
export type ValuesEntry = Extract<BriefEntryDto, { kind: 'values' }>

/** Every value item on a lineage, in order, each keyed as one. */
export async function valueItems(batch: Pick<Batch, 'fixture'>, lineageId: string) {
  const rows = await batch.fixture.db.pool.query<{ key: string }>(
    `SELECT idempotency_key AS key FROM agent_session_inbox
     WHERE session_lineage_id=$1 AND idempotency_key LIKE 'value:%' ORDER BY seq`,
    [lineageId],
  )
  const items = (await revisions(batch.fixture, lineageId))
    .map((item) => ({
      item,
      values: (item.changes ?? []).filter(
        (change): change is ValueChange => change.kind === 'value',
      ),
      stale: (item.changes ?? []).flatMap((change) =>
        change.kind === 'proposal' ? [change.proposal_id] : [],
      ),
    }))
    .filter(({ values }) => values.length)
  assert.equal(rows.rows.length, items.length, 'a value item is keyed otherwise')
  return items.map((item, index) => ({ ...item, key: rows.rows[index].key }))
}

/** One of a lot's values as an output names it now, whoever gave it. */
export async function reliedNow(
  { fixture, batchId }: Pick<Batch, 'fixture' | 'batchId'>,
  lotId: string,
  field: ReliedField,
) {
  const values = await transaction(fixture.db.pool, async (client) => {
    const { snapshot } = await captureInTransaction(client, fixture.config, batchId)
    return valuesInForce(client, snapshot, [lotId])
  })
  return { lot_id: lotId, field, ref: values.get(lotId)![field].ref }
}

/** Each proposal's stale reason, or null while it is current. */
export async function staleReason(batch: Pick<Batch, 'fixture'>, proposalId: string) {
  const rows = await batch.fixture.db.pool.query<{ reason: string }>(
    'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
    [proposalId],
  )
  return rows.rows[0]?.reason ?? null
}

/** The entries of the lot's brief as its session reads it now, or by `revision` the one sealed. */
export async function readLotEntries(
  batch: Batch,
  attemptId: string,
  lotId: string,
  revision?: string,
): Promise<BriefEntryDto[]> {
  const token = await running(batch.fixture, attemptId)
  const entries: BriefEntryDto[] = []
  let request: { page_token?: string; revision?: string } = revision ? { revision } : {}
  for (;;) {
    const page = await result(tools(batch).read_lot(token, { lot_id: lotId, ...request }))
    assert.equal(page.ok, true, JSON.stringify(page))
    entries.push(...page.brief!.entries)
    if (!page.brief!.next_page_token) {
      return entries
    }
    request = { page_token: page.brief!.next_page_token }
  }
}

/** The `values` entry the lot's brief gives its session now, or by `revision` the one sealed. */
export async function readValues(...read: Parameters<typeof readLotEntries>) {
  return (await readLotEntries(...read)).find(
    (entry): entry is ValuesEntry => entry.kind === 'values',
  )
}

/**
 * The Research session serving a lot, which publishes naming values as its brief gives them. With
 * `identity`, the lot's proposals now, it reads what it was told since it began and cites those.
 */
export async function researcher(
  batch: Batch,
  label = 'led 0603 red',
  identity?: readonly string[],
) {
  const { lot, jobId, attemptId } = await stageJob(batch, label, 'research')
  const sealed = (await inputOf(batch.fixture, attemptId)).manifest
  if (identity) {
    await acknowledgeInbox(batch, attemptId)
  }
  const manifest = identity ? { ...sealed, pinned_proposal_ids: [...identity] } : sealed
  const relied = (field: ReliedField, value: RecordValue | null, lotId = lot.id) => ({
    lot_id: lot.id,
    field,
    ref: valueRef(lotId, field, value),
  })
  const output = (
    values: object[] | undefined,
    fields = ['identity', 'quantity'],
    more?: object,
  ) => {
    const base = researchOutput(lot.id, manifest)
    return {
      ...base,
      relies_on: { ...base.relies_on, fields, ...(values ? { values } : {}) },
      ...(more ?? {
        description: { text: 'Red LEDs.', sources: base.sources, confidence: 'high' },
      }),
    }
  }
  const propose = async (proposal: object) =>
    result(tools(batch).propose(await running(batch.fixture, attemptId), { proposal }))
  /** Publishes naming these values, and gives the output's ID. */
  const publish = async (values: object[] | undefined, fields?: string[], more?: object) => {
    const published = await propose(output(values, fields, more))
    assert.equal(published.ok, true, JSON.stringify(published))
    return String(published.id)
  }
  const read = (revision?: string) => readValues(batch, attemptId, lot.id, revision)
  return { lot, jobId, attemptId, manifest, relied, output, propose, publish, read }
}

/** A value notice's changes, as `field: value`. */
export const toldNow = ({ values }: { values: readonly ValueChange[] }) =>
  values.map((change) => `${change.field}: ${change.to}`).sort()
