import type { PoolClient } from 'pg'
import {
  overrideReason,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type LotField,
  type RevisionChangeDto,
} from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { nextWriteKey } from '#/db/database.ts'
import { lineageLive, toldOverrides } from '#/agents/tools/inbox.service.ts'
import { selectProposalLineages } from './attempts/attempt-currentness.repository.ts'
import { notifyRevisionOnce, processingVisible } from './currentness.service.ts'
import { batchReadConfig } from './field-questions.service.ts'
import { lockJob, selectJobStanding } from './jobs/jobs.repository.ts'
import type { LatestFacts } from './lot-values.ts'
import { latestFacts } from './lot-values.service.ts'
import { decidedPartOf, readMatchLots } from './match/read.service.ts'
import { unseal } from './model.ts'
import { selectProposalsWithStale } from './proposals.repository.ts'
import { processingSnapshot } from './read.service.ts'
import { leadInputProfile } from './stage-policy.service.ts'
import {
  operatorFacts,
  operatorIdentityOf,
  overridesOf,
  placedFields,
  withLatestFacts,
  type FoundOverride,
  type OperatorIdentity,
  type ValueWrite,
} from './value-notices.ts'
import { staleBrokenReliance } from './value-reliance.service.ts'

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

/** Match's state for these lots, which the model reads each lot's identity with. */
async function matchOf(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  lotIds: readonly string[],
): Promise<BatchMatchDto> {
  const lots = []
  for (const lotId of lotIds) {
    lots.push(...(await readMatchLots(client, capture.id, lotId)))
  }
  return {
    batch_id: capture.id,
    capture_revision: capture.revision,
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
  const given = lots.filter((lotId) => identities.has(lotId) || facts.has(lotId))
  if (!given.length) {
    return []
  }
  const config = identities.size ? await batchReadConfig(client, binding, capture.id) : undefined
  const current = config
    ? await processingSnapshot(client, config, capture, { sessions: false })
    : { jobs: [] }
  const input = {
    capture,
    processing: withLatestFacts(current, [...facts.values()]),
    match: await matchOf(client, capture, [...identities.keys()]),
  }
  const placed = given.map((lotId) => ({ lotId, fields: placedFields(input, lotId) }))
  const fields = placed.flatMap((item) => [...item.fields.values()])
  const outputs = await publishedOutputs(client, fields, [...facts.values()])
  return placed.flatMap(({ lotId, fields }) =>
    overridesOf(capture, lotId, fields, outputs, identities.get(lotId), answered),
  )
}

/**
 * The outputs these fields are from, as they were published. One not already read is read by ID,
 * as the Processing read leaves out an output whose work has ended though Match still holds the
 * identity it gave.
 */
async function publishedOutputs(
  client: PoolClient,
  fields: readonly LotField[],
  facts: readonly LatestFacts[],
) {
  const outputs = new Map(facts.map((item) => [item.id, item.value]))
  const ids = new Set(fields.map((field) => field.proposal_id).filter((id) => !outputs.has(id)))
  const rows = ids.size ? (await selectProposalsWithStale(client, [...ids])).rows : []
  for (const row of rows) {
    outputs.set(row.id, unseal(row.value_bytes, row.value_digest))
  }
  return outputs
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

/** Tells each session its overrides, each lineage's in one item. */
async function tellOverrides(
  client: PoolClient,
  write: ValueWrite,
  overrides: readonly FoundOverride[],
) {
  if (!overrides.length) {
    return
  }
  const owners = await selectProposalLineages(client, [
    ...new Set(overrides.map((item) => item.proposalId)),
  ])
  const lineageOf = new Map(owners.rows.map((row) => [row.id, row.lineage]))
  for (const lineageId of [...new Set(lineageOf.values())].sort()) {
    const own = overrides.filter((item) => lineageOf.get(item.proposalId) === lineageId)
    // Both passes find an override the stale outputs left standing.
    const each = [...new Map(own.map((item) => [named(item), item])).values()]
    await tellLineage(client, write, lineageId, each)
  }
}

/**
 * Makes stale each output resting on a value no longer in force on these lots and tells its
 * session, and tells each session whose value the operator replaced, once for each pair of values.
 * A writer calls it once its change is applied and again after its own stale rows, since those can
 * both hide an agent's MPN or manufacturer and bring another into force. The outputs it makes stale
 * here can do the same, so it looks for overrides on both sides of them. It takes job locks, so it
 * runs before the writer takes the stream head. Gives the sessions it sent the write's answer.
 */
export async function valueNotices(
  client: PoolClient,
  binding: CaptureBinding,
  write: ValueWrite,
): Promise<string[]> {
  const { capture } = write
  if (!write.lotIds.length || capture.archived || !(await processingVisible(client))) {
    return []
  }
  // TODO(#1490): a batch with no Examine lead has Research values too, and they aren't judged.
  const judged = (await leadInputProfile(client, capture.id)) !== null
  const standing = judged ? await overridesInForce(client, binding, write) : []
  const { stale, answered } = await staleBrokenReliance(client, write)
  const exposed = judged && stale ? await overridesInForce(client, binding, write) : []
  await tellOverrides(client, write, [...standing, ...exposed])
  return answered
}
