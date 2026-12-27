import type { PoolClient } from 'pg'
import {
  lotFields,
  overrideReason,
  overrideText,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type RevisionChangeDto,
} from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { nextWriteKey } from '#/db/database.ts'
import { lineageLive, toldOverrides } from '#/agents/tools/inbox.service.ts'
import { selectProposalLineages } from './attempts/attempt-currentness.repository.ts'
import { notifyRevisionOnce, processingVisible } from './currentness.service.ts'
import { batchReadConfig } from './field-questions.service.ts'
import { lockJob, selectJobStanding } from './jobs/jobs.repository.ts'
import { decidedPartOf, readMatchLots } from './match/read.service.ts'
import { unseal } from './model.ts'
import { selectLatestLotFacts } from './proposals.repository.ts'
import { processingSnapshot } from './read.service.ts'
import { leadInputVersion } from './stage-policy.service.ts'
import {
  operatorFacts,
  operatorIdentityOf,
  overridesOf,
  withLatestFacts,
  type AnsweredFields,
  type FoundOverride,
  type LatestFacts,
  type OperatorIdentity,
} from './value-notices.ts'

/** The change a write made to what the field model reads, and the lots it made it to. */
export interface ValueWrite {
  /** Capture as the write left it. */
  capture: CaptureSnapshotDto
  lotIds: readonly string[]
  /** The fields the write set by answering a question. */
  answered?: AnsweredFields
  /** The revision a session sees the change at, when it isn't the capture's own yet. */
  briefRevision?: string
}

async function latestFacts(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<LatestFacts[]> {
  if (!lotIds.length) {
    return []
  }
  const rows = await selectLatestLotFacts(client, batchId, lotIds)
  return rows.rows.map((row) => ({
    id: row.id,
    messageId: row.message_id,
    value: unseal(row.value_bytes, row.value_digest),
  }))
}

/** What the operator said each lot is, for those they said it of. */
async function operatorIdentities(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  lotIds: readonly string[],
) {
  const identities = new Map<string, OperatorIdentity>()
  for (const lotId of lotIds) {
    const identity = operatorIdentityOf(capture, lotId, await decidedPartOf(client, lotId))
    if (identity) {
      identities.set(lotId, identity)
    }
  }
  return identities
}

/** Match's lots on the same Parts as these, which the model reads a lot's identity with. */
async function matchOf(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  lotIds: readonly string[],
): Promise<BatchMatchDto> {
  const parts = new Set(
    capture.lots
      .filter((lot) => lotIds.includes(lot.id))
      .flatMap((lot) => (lot.part_subject_id ? [lot.part_subject_id] : [])),
  )
  const lots = []
  for (const lot of capture.lots.filter((item) => !item.retired)) {
    if (lotIds.includes(lot.id) || (lot.part_subject_id && parts.has(lot.part_subject_id))) {
      lots.push(...(await readMatchLots(client, capture.id, lot.id)))
    }
  }
  return {
    batch_id: capture.id,
    capture_revision: capture.revision,
    pipeline: 'match',
    lots,
    questions: [],
  }
}

/**
 * The overrides in force on these lots. The facts are read from the lots' latest records alone;
 * the whole Processing read, which an MPN or manufacturer needs for what is current, is made only
 * when the operator gave some lot's identity.
 */
async function overridesInForce(
  client: PoolClient,
  binding: CaptureBinding,
  write: ValueWrite,
): Promise<FoundOverride[]> {
  const { capture, answered = [] } = write
  const lots = capture.lots
    .filter((lot) => !lot.retired && write.lotIds.includes(lot.id))
    .map((lot) => lot.id)
  const identities = await operatorIdentities(client, capture, lots)
  const facts = await latestFacts(
    client,
    capture.id,
    lots.filter((lotId) => operatorFacts(capture, lotId).length),
  )
  const given = lots.filter(
    (lotId) =>
      identities.has(lotId) ||
      facts.some((item) => (item.value as { subject_id?: string }).subject_id === lotId),
  )
  if (!given.length) {
    return []
  }
  const config = identities.size ? await batchReadConfig(client, binding, capture.id) : undefined
  const current = config
    ? await processingSnapshot(client, config, capture, { sessions: false })
    : { jobs: [] }
  const input = {
    capture,
    processing: withLatestFacts(current, facts),
    match: await matchOf(client, capture, [...identities.keys()]),
  }
  return given.flatMap((lotId) =>
    overridesOf(capture, lotId, lotFields(input, lotId), identities.get(lotId), answered),
  )
}

const named = (found: FoundOverride) => `${found.lotId}:${found.field}:${found.pair}`

/** Tells one lineage its overrides not told before, in one item. */
async function tellLineage(
  client: PoolClient,
  write: ValueWrite,
  lineageId: string,
  overrides: readonly FoundOverride[],
) {
  // Under the row its appends are serialized on, so two writers can't both find a pair untold.
  await lockJob(client, lineageId)
  const standing = await selectJobStanding(client, lineageId)
  if (!standing.rowCount || !(await lineageLive(client, lineageId))) {
    return
  }
  const told = await toldOverrides(client, lineageId, [
    ...new Set(overrides.map((item) => item.lotId)),
  ])
  const untold = overrides.filter((item) => !told.has(named(item)))
  if (!untold.length) {
    return
  }
  const worded = untold.map((item) => ({
    ...item,
    lot: write.capture.lots.find((lot) => lot.id === item.lotId)?.label ?? item.lotId,
    agentText: overrideText(item.field, item.agent, 'agent', item.observations),
    operatorText: overrideText(item.field, item.operator, 'operator', item.observations),
  }))
  const changes = worded.map((item): RevisionChangeDto => ({
    kind: 'override',
    lot_id: item.lotId,
    field: item.field,
    proposal_id: item.proposalId,
    agent_value: item.agentText,
    operator_value: item.operatorText,
    via: item.via,
    pair: item.pair,
  }))
  await notifyRevisionOnce(
    client,
    lineageId,
    `override:${nextWriteKey(client)}:${lineageId}`,
    {
      fields: [...new Set(worded.map((item) => item.coarse))].sort(),
      reason: overrideReason(
        worded.map((item) => ({
          lot: item.lot,
          field: item.field,
          agent: item.agentText,
          operator: item.operatorText,
        })),
      ),
      changes,
    },
    {
      origin: { by: 'operator' },
      briefRevision: write.briefRevision ?? write.capture.revision,
    },
  )
}

/**
 * Tells each session whose value the operator replaced on these lots, once for each pair of
 * values. A writer calls it once its change is applied and again after its own stale rows, since
 * those can both hide an agent's MPN or manufacturer and bring another into force. It takes job
 * locks, so it runs before the writer takes the stream head.
 */
export async function valueNotices(client: PoolClient, binding: CaptureBinding, write: ValueWrite) {
  const { capture } = write
  if (!write.lotIds.length || capture.archived || !(await processingVisible(client))) {
    return
  }
  // TODO(#1368): a batch with no Examine lead has Research values too, and they aren't judged.
  if ((await leadInputVersion(client, capture.id)) !== 'bench-intake-input/7') {
    return
  }
  const overrides = await overridesInForce(client, binding, write)
  if (!overrides.length) {
    return
  }
  const owners = await selectProposalLineages(client, [
    ...new Set(overrides.map((item) => item.proposalId)),
  ])
  const lineageOf = new Map(owners.rows.map((row) => [row.id, row.lineage]))
  for (const lineageId of [...new Set(lineageOf.values())].sort()) {
    await tellLineage(
      client,
      write,
      lineageId,
      overrides.filter((item) => lineageOf.get(item.proposalId) === lineageId),
    )
  }
}
