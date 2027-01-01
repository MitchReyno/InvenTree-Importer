import type { PoolClient } from 'pg'
import { captureSnapshot, testId } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto, MadeRecord } from '@invimport/contracts'
import { claimsReader } from '#/execution/claims.service.ts'
import { batchMadeRecords } from '#/review/made-records.service.ts'
import { newRecordsRun } from './effects-run.ts'
import { RUN } from './fake-executor.ts'
import type { Instead } from './fake-inventory.ts'
import type { NewRecords } from './new-records-plan.ts'

const reader = { actorId: RUN.actorId, targetContextId: testId('b', 1) }

/** A run of a new location, supplier and Part, and what is said of each. */
export async function newRecordsBatch(records: NewRecords, instead?: Instead) {
  const run = await newRecordsRun({ version: 5, ...records }, instead, {
    routes: [
      { match: /from "manual_run"/, reply: () => [[RUN.runId, '1', new Date(0)]] },
      { match: /select "executor_run"."id" from "executor_run"/, reply: () => [[RUN.runId]] },
    ],
  })
  const client = run.client as unknown as PoolClient
  const { plan } = run
  const [part] = plan.parts
  const [location] = plan.locations!
  const { name, description } = location!.spec
  /** The batch that plan was made from, with the location it drafts called `named`. */
  // TODO(#1620): the snapshot contract would refuse this batch's settings and drafts.
  const batch = (named = name) =>
    ({
      ...captureSnapshot(),
      source_id: plan.originalSourceKey,
      parts: [
        {
          id: part!.subjectId,
          label: 'Part',
          revision: '1',
          choice: { mode: 'create', spec: part!.spec },
        },
      ],
      settings_intent: { value: {}, default_location_draft: location!.draftId },
      reference_drafts: [
        {
          draft_id: location!.draftId,
          kind: 'location',
          value: { name: named, description, parent: { pk: location!.spec.parent } },
        },
      ],
    }) as unknown as CaptureSnapshotDto
  const config = { ...reader, targetId: plan.targetId }
  const read = (snapshot = batch(), claims = claimsReader(client)) =>
    batchMadeRecords(client, config, snapshot, claims)
  return { ...run, batch, client, location: location!, part: part!, read }
}

/** The same batch once its run has made every record, and what was said of it before. */
export async function appliedRecordsBatch() {
  const run = await newRecordsBatch({ makes: 'records', photographed: false })
  const before = await run.read()
  await run.apply()
  return { ...run, before }
}

export const kinds = (made: readonly MadeRecord[]) => made.map(({ kind }) => kind)
