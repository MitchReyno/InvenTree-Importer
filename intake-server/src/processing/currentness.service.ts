import type { PoolClient } from 'pg'
import type {
  ProcessingFieldDto,
  ReliedField,
  RevisionChangeDto,
  RevisionSourceDto,
} from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { appendSessionInbox, revisionSent } from '#/agents/tools/inbox.service.ts'
import {
  activeLotsOf,
  activeLotsOfObservation,
  batchRevision,
  observationSetVersion,
} from '#/capture/reads.service.ts'
import { selectLineageFacts } from './lot-groups.repository.ts'
import {
  selectProposalsCitingProposals,
  selectProposalsCitingEvidence,
  selectProposalsOnFields,
  selectLiveLeadJob,
  selectProposalLineages,
  selectProposalsOnObservations,
  selectProposalsCitingObservation,
  selectAttemptStage,
  selectEvidenceSourceIds,
  selectObservationVersion,
} from './attempts/attempt-currentness.repository.ts'
import { selectEvidenceLeadKnows } from './attempts/attempt-state.repository.ts'
import { selectProposalKinds, selectProposalsVisible } from './proposals.repository.ts'
import { selectLotSessionJobs } from './jobs/jobs.repository.ts'
import { selectLineagesPinningProposals } from './inputs.repository.ts'
import {
  insertCascadedStale,
  insertStaleProposals,
  insertCorrectedStale,
} from './proposal-staleness.repository.ts'
import { StaleReason } from './model.ts'
import {
  correctionTold,
  leavesIdentity,
  type ObservationCorrection,
} from './observation-correction.ts'

/** Who made a change, and the brief revision a `/7` session sees it at. */
export interface RevisionContext {
  /** `app` when the app found a mismatch without knowing who made the change. */
  origin:
    { by: 'operator' } | { by: 'session'; attemptId: string } | { by: 'app' } | { by: 'match' }
  briefRevision: string
}

/**
 * A revision a session is told about. An earlier session gets its fields and reason; a `/7`
 * session also gets each change, who made it and the brief revision (`revision/2`).
 */
export interface RevisionNotice {
  fields: readonly ProcessingFieldDto[]
  reason: string
  changes: readonly RevisionChangeDto[]
}

/** A `revision/2` item names at most this many changes; a revision with more is split. */
const MAX_REVISION_CHANGES = 100

interface LineageFacts {
  binding: CaptureBinding
  actorId: string
  /** The input version of the lineage's current attempt, which decides the revision's shape. */
  inputVersion: string | null
}

async function lineageFacts(client: PoolClient, lineageId: string): Promise<LineageFacts | null> {
  const rows = await selectLineageFacts(client, lineageId)
  const row = rows.rows[0]
  if (!row) {
    return null
  }
  return {
    binding: {
      actorId: row.actor_id,
      targetId: row.target_id,
      targetContextId: row.target_context_id,
    } as CaptureBinding,
    actorId: row.actor_id,
    inputVersion: row.input_version,
  }
}

/** A system notice (no actor) on a session's inbox, bound to the session's own batch. */
async function append(
  client: PoolClient,
  facts: LineageFacts,
  lineageId: string,
  idempotencyKey: string,
  kind: 'revision' | 'evidence',
  payload: Record<string, unknown>,
) {
  await appendSessionInbox(
    client,
    {
      binding: facts.binding,
      lineageId,
      actorId: null,
      idempotencyKey,
      kind,
      payload: payload as never,
    },
    { publish: false },
  )
}

async function evidenceNotice(
  client: PoolClient,
  lineageId: string,
  idempotencyKey: string,
  payload: { evidence_id: string; version_id: string },
) {
  const facts = await lineageFacts(client, lineageId)
  if (facts) {
    await append(client, facts, lineageId, idempotencyKey, 'evidence', payload)
  }
}

async function revisionSource(
  client: PoolClient,
  facts: LineageFacts,
  origin: RevisionContext['origin'],
): Promise<RevisionSourceDto> {
  if (origin.by === 'operator') {
    return { kind: 'operator', actor_id: facts.actorId }
  }
  if (origin.by === 'app') {
    return { kind: 'app' }
  }
  if (origin.by === 'match') {
    return { kind: 'match' }
  }
  const rows = await selectAttemptStage(client, origin.attemptId)
  return { kind: 'session', stage: rows.rows[0].stage, attempt_id: origin.attemptId }
}

/** Tells one session about a revision, in the shape its current input reads. */
export async function notifyRevision(
  client: PoolClient,
  lineageId: string,
  idempotencyKey: string,
  notice: RevisionNotice,
  context: RevisionContext,
) {
  const facts = await lineageFacts(client, lineageId)
  if (!facts) {
    return
  }
  // Cut by code point, as the contract counts, so no surrogate pair is split.
  const reason = [...notice.reason].slice(0, 2048).join('')
  if (facts.inputVersion !== 'bench-intake-input/7') {
    await append(client, facts, lineageId, idempotencyKey, 'revision', {
      fields: [...notice.fields],
      reason,
    })
    return
  }
  const base = {
    schema_version: 'bench-intake-revision/2' as const,
    fields: [...notice.fields],
    reason,
    source: await revisionSource(client, facts, context.origin),
    brief_revision: context.briefRevision,
  }
  const given = [...notice.changes]
  const changes =
    jsonbBytes({ ...base, changes: given }) > MAX_REVISION_PAYLOAD_BYTES
      ? valuesLeftOut(given, context.briefRevision)
      : given
  const valuesInBrief = changes.some((change, index) => change !== given[index])
  const head = { ...base, ...(valuesInBrief ? { values_in_brief: true as const } : {}) }
  const parts = inParts(head, changes)
  for (const [index, part] of parts.entries()) {
    const split = parts.length > 1
    await append(
      client,
      facts,
      lineageId,
      split ? `${idempotencyKey}:part${index + 1}` : idempotencyKey,
      'revision',
      {
        ...head,
        changes: part,
        ...(split ? { part: { index: index + 1, count: parts.length } } : {}),
      },
    )
  }
}

/** Tells a session about a revision once: a key already on its lineage, whole or in parts, stands. */
export async function notifyRevisionOnce(
  client: PoolClient,
  lineageId: string,
  idempotencyKey: string,
  notice: RevisionNotice,
  context: RevisionContext,
) {
  if (!(await revisionSent(client, lineageId, idempotencyKey))) {
    await notifyRevision(client, lineageId, idempotencyKey, notice, context)
  }
}

/** The inbox keeps a revision of at most this many bytes, as PostgreSQL stores it (`0030`). */
const MAX_REVISION_PAYLOAD_BYTES = 32_768

/**
 * At least the bytes PostgreSQL stores for a value as jsonb text: its JSON, with the space jsonb
 * adds after every separator counted for every colon and comma, inside strings too.
 */
function jsonbBytes(value: object) {
  const json = JSON.stringify(value)
  const separators = json.match(/[:,]/g)?.length ?? 0
  return Buffer.byteLength(json, 'utf8') + separators
}

/**
 * A revision whose values would pass the inbox's bound points to the brief instead (Mitch's
 * decision): each change still names what changed, and the long values, a correction's readings
 * and an answer's steps, are left to the brief, where they stay: a correction's by its observation
 * and revision, an answer's by its question. Field changes stay inline.
 */
function valuesLeftOut(
  changes: readonly RevisionChangeDto[],
  correctedAt: string,
): RevisionChangeDto[] {
  return changes.map((change): RevisionChangeDto => {
    if (change.kind === 'reading') {
      return {
        kind: 'reading_in_brief',
        observation_id: change.observation_id,
        revision: correctedAt,
      }
    }
    if (change.kind === 'answer') {
      return {
        kind: 'answer_in_brief',
        question_id: change.question_id,
        answer_id: change.answer_id,
      }
    }
    // A field change carries only a short Capture value, such as a quantity, which no brief
    // keeps as it was before; it stays inline.
    return change
  })
}

/**
 * The changes in order, in as few items as fit the inbox: at most `MAX_REVISION_CHANGES` each,
 * and within its byte bound. Nothing is left out; a session reads the parts in sequence.
 */
function inParts(head: object, changes: readonly RevisionChangeDto[]) {
  const parts: RevisionChangeDto[][] = []
  let part: RevisionChangeDto[] = []
  // The part field and a key's suffix fit in this allowance.
  const room = MAX_REVISION_PAYLOAD_BYTES - 128
  for (const change of changes) {
    const candidate = [...part, change]
    const full =
      candidate.length > MAX_REVISION_CHANGES || jsonbBytes({ ...head, changes: candidate }) > room
    if (full && part.length) {
      parts.push(part)
      part = [change]
    } else {
      part = candidate
    }
  }
  if (part.length) {
    parts.push(part)
  }
  return parts
}

/** Each proposal's published kind; a runner proposal of `/1` names none. */
async function proposalKinds(client: PoolClient, ids: readonly string[]) {
  if (!ids.length) {
    return new Map<string, string>()
  }
  const rows = await selectProposalKinds(client, ids)
  return new Map(rows.rows.map((row) => [row.id, row.kind]))
}

/** Changes naming each proposal that just went stale, for one session. */
export async function staleChanges(
  client: PoolClient,
  ids: readonly string[],
  reason: StaleReason,
): Promise<RevisionChangeDto[]> {
  const kinds = await proposalKinds(client, ids)
  return [...ids].sort().map((id) => ({
    kind: 'proposal',
    proposal_id: id,
    proposal_kind: kinds.get(id) ?? 'bench-intake-proposal/1',
    state: 'stale',
    reason,
  }))
}

/**
 * Deployments without Processing (manual capture only) grant capture roles nothing on its
 * tables; there is then no session to tell and nothing to mark stale.
 */
export async function processingVisible(client: PoolClient) {
  const rows = await selectProposalsVisible(client)
  return rows.rows[0]?.visible === true
}

/** Session lineages of a lot's Research and Images whose current attempt was not superseded. */
async function lotSessions(client: PoolClient, lotId: string) {
  const rows = await selectLotSessionJobs(client, lotId)
  return rows.rows.map((row) => row.id)
}

/**
 * Sessions started from one of these proposals rely on it even before publishing anything: each
 * live session pinned to one is added with the proposals it was pinned to.
 */
async function addPinned(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
  relied: Map<string, string[]>,
) {
  if (!ids.length) {
    return
  }
  const pinned = await selectLineagesPinningProposals(client, batchId, ids)
  for (const row of pinned.rows) {
    const reliedOn = row.pinned.filter((id) => ids.includes(id))
    relied.set(row.lineage, [...new Set([...(relied.get(row.lineage) ?? []), ...reliedOn])])
  }
}

/** The proposal ids of each lineage, from rows naming a proposal and the lineage holding it. */
function byLineage(rows: readonly { id: string; lineage: string }[]) {
  const lineages = new Map<string, string[]>()
  for (const row of rows) {
    lineages.set(row.lineage, [...(lineages.get(row.lineage) ?? []), row.id])
  }
  return lineages
}

/**
 * Marks proposals stale with everything built on them. Gives, for every lineage relying on any of
 * them, pinned ones included at any depth, which ones: the caller tells each once, with the change
 * that caused it.
 */
export async function supersede(
  client: PoolClient,
  batchId: string,
  rows: readonly { id: string; lineage: string }[],
  reason: 'answer_received' | 'operator_correction' | 'source_superseded',
  context: RevisionContext,
) {
  const ids = rows.map((row) => row.id)
  const relied = byLineage(rows)
  if (!ids.length) {
    return { ids, relied }
  }
  await insertStaleProposals(client, ids, reason)
  const cascaded = await cascadeAll(client, ids, reason, context, relied)
  await addPinned(client, batchId, [...ids, ...cascaded], relied)
  return { ids, relied }
}

/**
 * A field of a subject changed (an answer or an operator correction). Every current proposal
 * for that subject relying on one of the fields, and every proposal relying on one of those, is
 * stale in this transaction. Each relying session gets a revision notice: owners of those
 * proposals, and sessions pinned to them even if they have published nothing yet. Proposals
 * relying on other fields stay current. `except` is the session already told (the asker).
 */
export async function fieldsSuperseded(
  client: PoolClient,
  input: {
    batchId: string
    subjectId: string | null
    fields: readonly ProcessingFieldDto[]
    reason: 'answer_received' | 'operator_correction' | 'source_superseded'
    message: string
    key: string
    except?: string
    /** The fields' previous and new values, as a `/7` session is told them. */
    changes: readonly RevisionChangeDto[]
    context: RevisionContext
    /**
     * An answer, such as one in words, left the lot with no operator's quantity. Nothing then takes
     * precedence over a facts record's quantity, so the record is stale and its session told.
     */
    quantityUnset?: boolean
    /**
     * The lot's values that changed, when the caller knows them all. An output that names every one
     * of them is left to `valueNotices`, which knows whether its value really moved.
     */
    changed?: readonly ReliedField[]
  },
) {
  if (!(await processingVisible(client))) {
    return { stale: [] as string[], notified: [] as string[] }
  }
  const affected = await selectProposalsOnFields(
    client,
    input.batchId,
    input.subjectId,
    input.fields,
    { factsQuantity: input.quantityUnset, changed: input.changed },
  )
  const { ids, relied } = await supersede(
    client,
    input.batchId,
    affected.rows,
    input.reason,
    input.context,
  )
  relied.delete(input.except ?? '')
  const lineages = [...relied.keys()].sort()
  for (const lineage of lineages) {
    await notifyRevision(
      client,
      lineage,
      `${input.key}:${lineage}`,
      {
        fields: input.fields,
        reason: input.message,
        changes: [
          ...input.changes,
          ...(await staleChanges(client, relied.get(lineage)!, input.reason)),
        ],
      },
      input.context,
    )
  }
  return { stale: ids, notified: lineages }
}

/**
 * An observation joined a lot: its Research and Images sessions get a new-evidence notice for
 * the observation's photo. A finished session is resumed by the wake sweep, which picks up
 * unread inbox items.
 */
export async function observationAdded(client: PoolClient, lotId: string, observationId: string) {
  if (!(await processingVisible(client))) {
    return [] as string[]
  }
  const observation = await selectObservationVersion(client, observationId)
  if (!observation.rows[0]) {
    return []
  }
  const lineages = await lotSessions(client, lotId)
  // Keyed by the lot's set version, so an observation that leaves and returns is noticed again.
  const version = await setVersion(client, lotId)
  for (const lineage of lineages) {
    await evidenceNotice(
      client,
      lineage,
      `observation:${observationId}:${lotId}:${version}`,
      observation.rows[0],
    )
  }
  return lineages
}

/**
 * An observation left a lot: proposals citing it become stale, and their sessions are told to
 * revise them. `lotTo` is the lot it moved to, if any.
 */
export async function observationRemoved(
  client: PoolClient,
  lotId: string,
  observationId: string,
  lotTo: string | null,
  context: RevisionContext,
) {
  if (!(await processingVisible(client))) {
    return [] as string[]
  }
  const citing = await selectProposalsCitingObservation(client, observationId, lotId)
  if (citing.rows.length) {
    await insertCascadedStale(
      client,
      citing.rows.map((row) => row.id),
      'evidence_removed',
    )
  }
  const moved: RevisionChangeDto = {
    kind: 'observation',
    observation_id: observationId,
    lot_from: lotId,
    lot_to: lotTo,
  }
  for (const row of citing.rows) {
    await notifyRevision(
      client,
      row.lineage,
      `removed:${observationId}:${lotId}:${row.id}`,
      {
        fields: row.fields.length ? (row.fields as ProcessingFieldDto[]) : ['identity'],
        reason: 'An observation a proposal cited left the lot; revise the proposal.',
        changes: [moved, ...(await staleChanges(client, [row.id], 'evidence_removed'))],
      },
      context,
    )
  }
  const ids = citing.rows.map((row) => row.id)
  await cascadeAll(client, ids, 'evidence_removed', context)
  // The lot's own sessions hear about the change too, whether or not they cited it.
  const version = await setVersion(client, lotId)
  const told = new Set(citing.rows.map((row) => row.lineage))
  for (const lineage of await lotSessions(client, lotId)) {
    if (!told.has(lineage)) {
      await notifyRevision(
        client,
        lineage,
        `removed:${observationId}:${lotId}:${version}`,
        {
          fields: ['identity'],
          reason: 'An observation left the lot; check what relied on it.',
          changes: [moved],
        },
        context,
      )
    }
  }
  return ids
}

async function setVersion(client: PoolClient, lotId: string) {
  const rows = await observationSetVersion(client, lotId)
  return rows.rows[0]?.version ?? '0'
}

/**
 * Proposals relying on newly stale ones through a `proposal` source are stale for the same
 * reason, in the same transaction, and their sessions are told; Inventory then waits.
 */
async function cascadeStale(
  client: PoolClient,
  ids: readonly string[],
  reason: StaleReason,
  context: RevisionContext,
  /** When given, each newly stale proposal is added to its lineage here instead of told. */
  collect?: Map<string, string[]>,
) {
  if (!ids.length) {
    return []
  }
  const downstream = await selectProposalsCitingProposals(client, ids[0], ids)
  if (downstream.rows.length) {
    await insertCascadedStale(
      client,
      downstream.rows.map((row) => row.id),
      reason,
    )
  }
  for (const row of downstream.rows) {
    if (collect) {
      collect.set(row.lineage, [...(collect.get(row.lineage) ?? []), row.id])
      continue
    }
    await notifyRevision(
      client,
      row.lineage,
      `cascade:${row.id}`,
      {
        fields: row.fields.length ? (row.fields as ProcessingFieldDto[]) : ['identity'],
        reason: 'A proposal this one relied on is no longer current; revise it.',
        changes: await staleChanges(client, [row.id], reason),
      },
      context,
    )
  }
  return downstream.rows.map((row) => row.id)
}

/** Every proposal downstream of newly stale ones, level by level. */
export async function cascadeAll(
  client: PoolClient,
  ids: readonly string[],
  reason: StaleReason,
  context: RevisionContext,
  collect?: Map<string, string[]>,
) {
  let level = ids
  const all: string[] = []
  // Each level stales only proposals not yet stale, so the walk ends, cycles included, and
  // reaches everything built on them however deep.
  while (level.length) {
    level = await cascadeStale(client, level, reason, context, collect)
    all.push(...level)
  }
  return all
}

/**
 * After a regroup: results relying on the lot's stale identities and facts are stale too. When the
 * operator regrouped, the session that published them is told, so it can publish again.
 */
export async function lotRegroupedNotices(
  client: PoolClient,
  staleIds: readonly string[],
  context: RevisionContext,
) {
  if (!staleIds.length || !(await processingVisible(client))) {
    return
  }
  await cascadeAll(client, staleIds, 'lot_regrouped', context)
  if (context.origin.by !== 'operator') {
    return
  }
  const owners = await selectProposalLineages(client, staleIds)
  for (const row of owners.rows) {
    await notifyRevision(
      client,
      row.lineage,
      `regrouped:${row.id}`,
      {
        fields: [row.facts ? 'quantity' : 'identity'],
        // Only the lead session publishes identities and facts; a lot session revises what it found.
        reason: row.lead
          ? `The operator changed this lot’s observations; publish its ${row.facts ? 'facts' : 'identity'} again.`
          : 'The operator changed this lot’s observations; revise what relied on them.',
        changes: await staleChanges(client, [row.id], 'lot_regrouped'),
      },
      context,
    )
  }
}

/** The batch's Examine lead lineage while its session can still be told, if any. */
async function leadSession(client: PoolClient, batchId: string) {
  const rows = await selectLiveLeadJob(client, batchId)
  return rows.rows[0]?.id ?? null
}

/**
 * Of the items removed or restored, those the lead is told of: its own to examine, and any it
 * already has or was told was deleted. Both directions ask this, so it never last hears that a file
 * is deleted when it is back.
 */
async function toldToLead(
  client: PoolClient,
  batchId: string,
  lead: string,
  { evidenceIds, leadEvidenceIds }: { evidenceIds: readonly string[]; leadEvidenceIds: string[] },
) {
  const { rows } = await selectEvidenceLeadKnows(client, batchId, lead, evidenceIds)
  return new Set([...leadEvidenceIds, ...rows.map((row) => row.evidence_id)])
}

async function captureRevision(client: PoolClient, batchId: string) {
  const rows = await batchRevision(client, batchId)
  return rows.rows[0].revision
}

/**
 * Evidence items were removed at media `revision`. Every current proposal relying on one of them, through
 * a cited version, an observation on one of its versions or one of its evidence notes, wherever the
 * proposal names it (its sources, its catalogue values or `relies_on`), is stale
 * with `evidence_removed`, and so is everything built on those. The Examine lead gets a batch
 * notice naming those `toldToLead` gives, and one if it relied on any; the affected lots' Research
 * and Images sessions get a notice each. Each is keyed by the revision, so a later removal after a
 * restore is told again.
 */
export async function evidenceRemoved(
  client: PoolClient,
  input: {
    batchId: string
    evidenceIds: readonly string[]
    lotIds: readonly string[]
    /** Those that were the Examine lead's own (`isLeadEvidence`). */
    leadEvidenceIds: string[]
    revision: string
  },
) {
  if (!(await processingVisible(client))) {
    return { stale: [] as string[], notified: [] as string[] }
  }
  // `revision` is the media revision; a session's brief names the capture revision.
  const context: RevisionContext = {
    origin: { by: 'operator' },
    briefRevision: await captureRevision(client, input.batchId),
  }
  const cited = await selectEvidenceSourceIds(client, input.batchId, input.evidenceIds)
  const { versions, observations, notes } = cited.rows[0]
  // The lots whose members lose their evidence, so whose observation sets Capture shows changed.
  const memberLots = await activeLotsOf(client, observations)
  const lotsOf = [...new Set([...input.lotIds, ...memberLots.rows.map((row) => row.lot_id)])]
  // A session proposal cites in its value (every value's sources, and a research/1 datasheet's
  // retained version, as `proposalCitations` lists them) and relies through `relies_on`; any of
  // them counts.
  const affected = await selectProposalsCitingEvidence(
    client,
    input.batchId,
    versions,
    observations,
    notes,
    lotsOf,
  )
  const ids = affected.rows.map((row) => row.id)
  if (ids.length) {
    await insertCascadedStale(client, ids, 'evidence_removed')
    await cascadeAll(client, ids, 'evidence_removed', context)
  }
  const lead = await leadSession(client, input.batchId)
  const relied = byLineage(affected.rows)
  for (const lotId of input.lotIds) {
    for (const lineage of await lotSessions(client, lotId)) {
      relied.set(lineage, relied.get(lineage) ?? [])
    }
  }
  const leadTold = lead ? await toldToLead(client, input.batchId, lead, input) : new Set<string>()
  if (lead && leadTold.size) {
    relied.set(lead, relied.get(lead) ?? [])
  }

  const removedOf = (lineage: string): RevisionChangeDto[] =>
    input.evidenceIds
      .filter((evidenceId) => lineage !== lead || leadTold.has(evidenceId))
      .map((evidenceId) => ({ kind: 'evidence', evidence_id: evidenceId, removed: true }))

  const lineages = [...relied.keys()].sort()
  for (const lineage of lineages) {
    await notifyRevision(
      client,
      lineage,
      `evidence_removed:${input.revision}:${lineage}`,
      {
        fields: ['identity'],
        reason:
          lineage === lead
            ? 'The operator deleted evidence from this batch; observations on it no longer count. Revise the lots that relied on them.'
            : 'The operator deleted evidence this lot used; revise what relied on it.',
        changes: [
          ...removedOf(lineage),
          ...(await staleChanges(client, relied.get(lineage)!, 'evidence_removed')),
        ],
      },
      context,
    )
  }
  return { stale: ids, notified: lineages }
}

/**
 * The operator corrected an observation at `revision`. For `/7` work, every current `/7` proposal
 * relying on it is stale (`operator_correction`), with what relies on it, and the batch's `/7`
 * lead, the observation's lot's sessions and those proposals' sessions are each told once, naming
 * what changed before and after. A count or same-item mark leaves the lot's identity current, and
 * is told only to the lead and the sessions whose work it staled. A `/7` lead is woken by it, as
 * by any unread item. Earlier inputs' proposals and sessions are left as they were.
 */
export async function observationCorrected(
  client: PoolClient,
  input: ObservationCorrection & {
    batchId: string
    observationId: string
    /** Other observations the change also alters, such as a same-item group's roots. */
    alsoAlters?: readonly string[]
    revision: string
    /** The operator's correction, or the Examine session revising its own observation. */
    origin?: RevisionContext['origin']
  },
) {
  if (!(await processingVisible(client))) {
    return { stale: [] as string[], notified: [] as string[] }
  }
  const origin = input.origin ?? { by: 'operator' as const }
  const reason: StaleReason = origin.by === 'operator' ? 'operator_correction' : 'source_superseded'
  const context: RevisionContext = { origin, briefRevision: input.revision }
  const identityStands = leavesIdentity(input)
  const relying = await selectProposalsOnObservations(
    client,
    input.batchId,
    input.observationId,
    input.alsoAlters ?? [],
    identityStands,
  )
  const ids = relying.rows.map((row) => row.id)
  // TODO(#1091): no test reaches this branch; only a `/6` proposal could rely on it unassigned.
  // A join is news only to what relied on the observation unassigned; the lot's set tells the rest.
  if (input.joined && !ids.length) {
    return { stale: [] as string[], notified: [] as string[] }
  }
  if (ids.length) {
    await insertCorrectedStale(client, ids, reason)
  }
  // Everything built on them is stale too; each session is told once, below, with all of it.
  const relied = byLineage(relying.rows)
  const cascaded = ids.length ? await cascadeAll(client, ids, reason, context, relied) : []
  await addPinned(client, input.batchId, [...ids, ...cascaded], relied)
  if (!identityStands) {
    const lot = await activeLotsOfObservation(client, input.observationId)
    for (const row of lot.rows) {
      for (const lineage of await lotSessions(client, row.lot_id)) {
        relied.set(lineage, relied.get(lineage) ?? [])
      }
    }
  }
  const lead = await leadSession(client, input.batchId)
  if (lead) {
    relied.set(lead, relied.get(lead) ?? [])
  }
  const corrected: RevisionChangeDto[] = [
    ...(input.reading
      ? [
          {
            kind: 'reading' as const,
            observation_id: input.observationId,
            reading_from: input.reading.before,
            reading_to: input.reading.after,
          },
        ]
      : []),
    ...(input.region
      ? [
          {
            kind: 'region' as const,
            observation_id: input.observationId,
            region_from: input.region.before,
            region_to: input.region.after,
          },
        ]
      : []),
    ...(input.sameItem ?? []).map((mark) => ({
      kind: 'same_item' as const,
      observation_id: mark.observationId,
      same_as_from: mark.before,
      same_as_to: mark.after,
    })),
    ...(input.joined
      ? [
          {
            kind: 'observation' as const,
            observation_id: input.observationId,
            lot_from: null,
            lot_to: input.joined,
          },
        ]
      : []),
    ...(input.count
      ? [
          {
            kind: 'count' as const,
            observation_id: input.observationId,
            count_from: input.count.before,
            count_to: input.count.after,
          },
        ]
      : []),
  ]
  const notified: string[] = []
  for (const lineage of [...relied.keys()].sort()) {
    // Only `/7` sessions are told of a corrected reading; earlier ones keep today's notices.
    const facts = await lineageFacts(client, lineage)
    if (facts?.inputVersion !== 'bench-intake-input/7') {
      continue
    }
    await notifyRevision(
      client,
      lineage,
      // A join is told apart from a correction made in the same edit.
      `${input.joined ? 'joined' : 'reading'}:${input.observationId}:${input.revision}:${lineage}`,
      {
        ...correctionTold({
          bySession: origin.by === 'session',
          toLead: lineage === lead,
          identityStands,
        }),
        changes: [...corrected, ...(await staleChanges(client, relied.get(lineage)!, reason))],
      },
      context,
    )
    notified.push(lineage)
  }
  return { stale: ids, notified }
}

/**
 * Restored items `toldToLead` gives reach the Examine lead as new evidence, keyed by the restore
 * revision: the Examine trigger doesn't repeat a version in the lead's manifest or an earlier notice.
 */
export async function evidenceRestored(
  client: PoolClient,
  input: {
    batchId: string
    versions: readonly { evidenceId: string; versionId: string }[]
    /** Those that are the Examine lead's own (`isLeadEvidence`). */
    leadEvidenceIds: string[]
    revision: string
  },
) {
  if (!(await processingVisible(client))) {
    return [] as string[]
  }
  const lead = await leadSession(client, input.batchId)
  if (!lead) {
    return []
  }
  const told = await toldToLead(client, input.batchId, lead, {
    evidenceIds: input.versions.map((version) => version.evidenceId),
    leadEvidenceIds: input.leadEvidenceIds,
  })
  for (const version of input.versions.filter(({ evidenceId }) => told.has(evidenceId))) {
    await evidenceNotice(client, lead, `restored:${version.evidenceId}:${input.revision}`, {
      evidence_id: version.evidenceId,
      version_id: version.versionId,
    })
  }
  return told.size ? [lead] : []
}
