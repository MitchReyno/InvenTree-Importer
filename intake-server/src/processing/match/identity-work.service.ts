import type { Pool, PoolClient } from 'pg'
import { IntakeError } from '#/errors/intake-error.ts'
import { strictJson } from '@invimport/contracts/json'
import {
  validate,
  type CaptureSnapshotDto,
  type MatchIdentityDto,
  type MatchKeyDto,
  type MatchQuestionKindDto,
  type MatchQuestionNoteDto,
  type ProcessingInputV7Dto,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
  type StageProposalDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { lockCaptureForInputSettlement } from '#/capture/capture.service.ts'
import { recordLotLabel } from '#/capture/evidence-observations.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { notifyRevision } from '#/processing/currentness.service.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { pinnedIdentityCurrent } from '#/processing/stable-identity.service.ts'
import { ToolRefusal } from '#/agents/tools/refusal.ts'
import {
  amendedFields,
  amendmentKind,
  identifiedLabel,
  identityFull,
  identityKeys,
  MAX_AMENDMENTS,
  identityProposals,
  mergeIdentity,
  operatorFields,
  pinsOf,
  searchKeysOf,
  withAmendment,
  withNote,
} from './identity.service.ts'
import { addsKey, namesCompany, operatorKeys, noteKeys, searchable } from './keys.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { matchQuestion } from './questions.ts'
import { appliedMode, effectiveMatch, reliesOnMovedOutcome } from './modes.service.ts'
import { keyedFailureRun, type KeyedFailureRun } from '#/events/failure-run.ts'
import type { processingIdentityWork } from './schema.ts'
import { openMatchQuestion, settleWithoutReads, tellOutcome } from './settle.service.ts'
import {
  currentBinding,
  decodeIdentity,
  lockMatch,
  operatorKeysOf,
  requestSearch,
  sameBinding,
  type MatchRow,
} from './state.service.ts'
import { lockLot } from '#/capture/reads.service.ts'
import {
  leadJobOfBatch,
  proposalJobId,
  proposalSealedValue,
  proposalMatchOfLot,
} from '#/processing/reads.service.ts'
import { addSupersededStale } from '#/processing/writes.service.ts'
import {
  insertIdentityWork,
  insertWorkSettlement,
  selectIdentityWork,
  selectMergedRevisions,
  selectPendingProposals,
  selectPendingWork,
  selectWorkSettlement,
} from './identity-work.repository.ts'
import { updateMatchAsked } from './match.repository.ts'

/** Pending work the writer loop applies per pass, oldest first. */
export const IDENTITY_WORK_LIMIT = 10

type WorkRow = typeof processingIdentityWork.$inferSelect
type Settlement = 'merged' | 'question' | 'superseded' | 'ignored'

/** The session publishing the work, as the tool handler knows it. */
interface Publisher {
  batchId: string
  lineageId: string
  attemptId: string
  manifest: ProcessingInputV7Dto
}

/** Whether a Research proposal is identity work: an amendment, or match notes adding keys. */
function workKind(proposal: StageProposalDto) {
  if (proposal.schema_version === 'research-identity/1') {
    return 'amendment' as const
  }
  if (
    proposal.schema_version === 'research/1' &&
    noteKeys(proposal.match_notes, undefined).length
  ) {
    return 'note' as const
  }
  return undefined
}

/** The lot's identity revision this session last knew: sealed, delivered by Match, or its own. */
async function knownRevisions(client: PoolClient, publisher: Publisher, lotId: string) {
  const known = new Set<bigint>()
  const sealed = 'match' in publisher.manifest ? publisher.manifest.match : undefined
  if (sealed?.identity_revision) {
    known.add(BigInt(sealed.identity_revision))
  }
  const applied = await appliedMode(client, publisher.attemptId, lotId)
  if (applied) {
    known.add(applied.identityRevision)
  }
  // Revisions its own amendments made: a later amendment of the same session builds on them.
  const own = await selectMergedRevisions(client, lotId, publisher.lineageId)
  for (const row of own.rows) {
    known.add(BigInt(row.revision))
  }
  return known
}

async function pendingWork(client: PoolClient, lotId: string) {
  const rows = await selectPendingWork(client, lotId)
  return rows[0]?.proposalId
}

/**
 * Records a Research proposal's identity work as pending, under the lot's Match lock, in its
 * publication transaction on the runner connection: an amendment, or a full-mode proposal whose
 * match notes add keys. The session worker's writer loop applies it. Refused as correctable while
 * earlier work for the lot is pending, or when the lot's identity changed since the session last
 * knew it by anyone else.
 */
export async function recordIdentityWork(
  client: PoolClient,
  publisher: Publisher,
  proposal: StageProposalDto,
  proposalId: string,
) {
  const kind = workKind(proposal)
  if (!kind || publisher.manifest.stage !== 'research') {
    return
  }
  const lotId = proposal.subject_id
  const row = await lockMatch(client, lotId)
  if (!row) {
    throw new ToolRefusal(
      'stale',
      'Match has not searched this lot yet; read your inbox and retry.',
    )
  }
  const identity = decodeIdentity(row)
  const operator = await operatorKeysOf(client, lotId, identity)
  const proposals = await identityProposals(client, identity)
  // Counted past the search's bound, so a key that wouldn't fit is refused, not cut short.
  const held = identityKeys(proposals, operator, Number.POSITIVE_INFINITY)
  if (proposal.schema_version === 'research-identity/1') {
    proposals.amendments.push({ id: proposalId, value: proposal })
  } else if (proposal.schema_version === 'research/1') {
    proposals.notes.push({ id: proposalId, value: proposal })
  }
  const carried = identityKeys(proposals, operator, Number.POSITIVE_INFINITY)
  // Notes only add keys: one that adds none changes nothing in the lot's identity.
  if (kind === 'note' && !addsKey(held, carried)) {
    return
  }
  const pending = await pendingWork(client, lotId)
  if (pending) {
    throw new ToolRefusal(
      'stale',
      `Your earlier proposal ${pending} for this lot is still being applied. Wait for the revision that names its identity revision, then publish again.`,
    )
  }
  const full = identityFull(identity, kind, carried)
  if (full) {
    throw new ToolRefusal('capacity_reached', full)
  }
  // Nothing it rests on was published under an outcome or identity the lot has moved on from.
  const relied = proposal.relies_on.sources.flatMap((source) =>
    source.kind === 'proposal' ? [source.proposal_id] : [],
  )
  // An amendment can't rest on the lot's own research/1 or images/1: merging it moves the
  // identity those were published under, which would make it rest on stale outputs.
  if (kind === 'amendment' && (await restsOnLotOutput(client, relied, lotId))) {
    throw new ToolRefusal(
      'validation_failed',
      "An identity amendment can't rely on this lot's research/1 or images/1; cite the evidence and notes instead.",
    )
  }
  if (await reliesOnMovedOutcome(client, relied)) {
    throw new ToolRefusal(
      'stale',
      'A proposal this relies on was published under an earlier Match outcome or identity. Read your inbox and brief, then publish again.',
    )
  }
  const known = await knownRevisions(client, publisher, lotId)
  // Work builds on the identity and binding the session works under; one sealed without them, or
  // under a binding Capture has since moved from, is refused.
  const working = await effectiveMatch(
    client,
    publisher.attemptId,
    'match' in publisher.manifest ? publisher.manifest.match : undefined,
    lotId,
  )
  if (!sameBinding(working?.binding, await currentBinding(client, lotId))) {
    throw new ToolRefusal(
      'stale',
      'Capture moved this lot since your session started on it. Read your inbox and brief, then publish again.',
    )
  }
  if (!known.has(row.identityRevision)) {
    throw new ToolRefusal(
      'stale',
      "The lot's identity changed since you last read it. Read your inbox and brief, then publish again.",
    )
  }
  await insertIdentityWork(client, {
    proposalId,
    kind,
    lotId,
    batchId: publisher.batchId,
    lineageId: publisher.lineageId,
    attemptId: publisher.attemptId,
    baseRevision: row.identityRevision,
    binding: await currentBinding(client, lotId),
  })
}

async function settleWork(
  client: PoolClient,
  work: WorkRow,
  outcome: Settlement,
  identityRevision: bigint,
  extra: { labelSuggestion?: string; questionId?: string } = {},
) {
  await insertWorkSettlement(client, {
    proposalId: work.proposalId,
    outcome,
    identityRevision,
    labelSuggestion: extra.labelSuggestion ?? null,
    questionId: extra.questionId ?? null,
  })
}

async function proposalOf(client: PoolClient, proposalId: string) {
  const rows = await proposalSealedValue(client, proposalId)
  const found = rows.rows[0]
  if (!found || !sha256(found.value_bytes).equals(found.value_digest)) {
    throw new Error('identity_work_proposal_corrupt')
  }
  return strictJson(found.value_bytes.toString('utf8'))
}

/**
 * The identifiers the operator confirmed, whoever's identity the lot has: those its empty new Part
 * keeps, or its draft's MPN with the company they chose. A bare name isn't a confirmed identifier.
 */
async function confirmedKeysOf(client: PoolClient, snapshot: CaptureSnapshotDto, row: MatchRow) {
  const lot = snapshot.lots.find((candidate) => candidate.id === row.lotId)
  if (!lot) {
    return []
  }
  const kept = await keptIdentifiers(client, snapshot, lot, row)
  if (kept) {
    return kept.filter(namesCompany)
  }
  // TODO(#1831): an MPN whose manufacturer is a draft isn't counted.
  return operatorKeys(snapshot, lot).filter(
    (key) => key.kind === 'mpn' && key.manufacturer_pk !== undefined,
  )
}

/** Whether any of these proposals is a research/1 or images/1 published for the lot. */
async function restsOnLotOutput(client: PoolClient, proposalIds: readonly string[], lotId: string) {
  if (!proposalIds.length) {
    return false
  }
  const rows = await proposalMatchOfLot(client, proposalIds, lotId)
  return (rows.rowCount ?? 0) > 0
}

/** Tells a lineage the lot's identity revision, before and after, and which fields changed. */
async function tellIdentity(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lineageId: string,
  lotId: string,
  from: bigint,
  to: bigint,
  fields: ReturnType<typeof amendedFields>,
  context: {
    origin: { by: 'session'; attemptId: string } | { by: 'app' }
    reason: string
    /** The work it settles: two settled at the same revisions are told apart. */
    proposalId: string
  },
) {
  await notifyRevision(
    client,
    lineageId,
    `identity:${lotId}:${from}:${to}:${lineageId}:${context.proposalId}`,
    {
      fields: ['identity'],
      reason: context.reason,
      changes: [
        {
          kind: 'identity',
          lot_id: lotId,
          from: from.toString(),
          to: to.toString(),
          fields: [...fields],
        },
      ],
    },
    { origin: context.origin, briefRevision: snapshot.revision },
  )
}

/** The Research job whose proposal this work applies. */
async function workJob(client: PoolClient, work: WorkRow) {
  return (await proposalJobId(client, work.proposalId))[0]?.jobId
}

/** The batch's Examine lead lineage, which hears of the fields Research added. */
async function leadLineage(client: PoolClient, batchId: string) {
  const rows = await leadJobOfBatch(client, batchId)
  return rows.rows[0]?.id
}

/**
 * Opens a match question without a remote search: a new search generation, settled at once with
 * no reads, so any search still in flight is discarded when it arrives and Check again waits for
 * the answer. The question is pinned to that generation. Caller holds the capture and Match locks.
 */
async function askWithoutSearch(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow,
  work: WorkRow,
  input: {
    identity: MatchIdentityDto
    keys: readonly MatchKeyDto[]
    coreKeys: readonly MatchKeyDto[]
    kind: MatchQuestionKindDto
    notes: MatchQuestionNoteDto[]
  },
) {
  const requested = await requestSearch(client, {
    batchId: row.batchId,
    lotId: row.lotId,
    identity: input.identity,
    keys: input.keys,
    coreKeys: input.coreKeys,
    reason: 'amendment_question',
    asker: await workJob(client, work),
  })
  const generation = BigInt(requested.generation)
  const result = await settleWithoutReads(client, config, requested.request, input.notes)
  const fresh = (await lockMatch(client, row.lotId))!
  const label = snapshot.lots.find((lot) => lot.id === row.lotId)?.label ?? 'this lot'
  const question = matchQuestion(input.kind, label, result)
  const opened = await openMatchQuestion(client, fresh, question, generation)
  await updateMatchAsked(
    client,
    row.lotId,
    generation.toString(),
    opened.revision.toString(),
    opened.id,
    'question',
    ['research', 'images'],
  )
  await tellOutcome(client, snapshot, row.lotId, fresh.outcomeRevision, opened.revision)
  return { revision: requested.identityRevision, questionId: opened.id }
}

/** What the operator is shown of an amendment: its summary, and what it tried. */
function amendmentNotes(amendment: ResearchIdentityV1Dto): MatchQuestionNoteDto[] {
  const notes: MatchQuestionNoteDto[] = [
    { stage: 'research', kind: 'relation', text: [...amendment.summary].slice(0, 512).join('') },
  ]
  for (const tried of amendment.tried ?? []) {
    notes.push({
      stage: 'research',
      kind: 'negative',
      text: [...`Tried: ${tried}`].slice(0, 512).join(''),
    })
  }
  return notes.slice(0, 16)
}

/** What the operator is shown of a replacing amendment: both identities' part numbers. */
function conflictNotes(
  before: ReturnType<typeof mergeIdentity>,
  amendment: ResearchIdentityV1Dto,
): MatchQuestionNoteDto[] {
  const named = before
    .filter((field) => field.field === 'mpn' || field.field === 'manufacturer')
    .map((field) => field.value)
  const examine = [...new Set(named)].join(' ')
  const research = [amendment.mpn, amendment.manufacturer].filter(Boolean).join(' ')
  const text = `Research says this is ${research || 'a different part'}; the identity so far is ${examine || 'unnamed'}.`
  const conflict: MatchQuestionNoteDto = {
    stage: 'research',
    kind: 'negative',
    text: [...text].slice(0, 512).join(''),
  }
  return [conflict, ...amendmentNotes(amendment)].slice(0, 16)
}

/**
 * Applies one amendment that still builds on the lot's identity. Unresolved and replacing
 * amendments, and a refinement that still leaves nothing to search with while identifying, ask
 * the operator without a search; a refinement is merged, searched, and updates an agent-made,
 * unedited lot's label (an edited lot gets the label as a suggestion).
 */
async function applyAmendment(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow,
  work: WorkRow,
  amendment: ResearchIdentityV1Dto,
) {
  const identity = decodeIdentity(row)
  if ((identity.amendments?.length ?? 0) >= MAX_AMENDMENTS) {
    return { settlement: 'ignored' as const, revision: row.identityRevision }
  }
  const baseId = identity.kind === 'examine' ? identity.proposal_id : undefined
  const operator = await operatorKeysOf(client, row.lotId, identity)
  const before = mergeIdentity(await identityProposals(client, identity), baseId, operator)
  // The identifiers the operator confirmed are checked as confirmed, whatever the identity's origin
  // and whatever earlier amendments merged over them.
  const judged = [...before, ...operatorFields(await confirmedKeysOf(client, snapshot, row))]
  const kind = amendmentKind(judged, amendment)
  const amended = withAmendment(identity, work.proposalId)
  const proposals = await identityProposals(client, amended)
  const { keys, coreKeys } = await searchKeysOf(client, amended, operator)
  if (kind === 'replacing') {
    // Not merged: the identity stands until the operator decides.
    const asked = await askWithoutSearch(client, config, snapshot, row, work, {
      identity,
      ...(await searchKeysOf(client, identity, operator)),
      kind: 'conflict',
      notes: conflictNotes(judged, amendment),
    })
    return { settlement: 'question' as const, ...asked }
  }
  const identifying = row.state === 'identifying'
  if (kind === 'unresolved' || (identifying && !searchable(keys))) {
    const asked = await askWithoutSearch(client, config, snapshot, row, work, {
      identity: amended,
      keys,
      coreKeys,
      kind: 'unresolved',
      notes: amendmentNotes(amendment),
    })
    return { settlement: 'question' as const, ...asked }
  }
  const requested = await requestSearch(client, {
    batchId: row.batchId,
    lotId: row.lotId,
    identity: amended,
    keys,
    coreKeys,
    reason: 'amendment',
    asker: await workJob(client, work),
  })
  const label = identifiedLabel(mergeIdentity(proposals, baseId, operator))
  return { settlement: 'merged' as const, revision: requested.identityRevision, label }
}

/**
 * Writes an identified label to an agent-made, unedited lot, or returns it as a suggestion for
 * one the operator made or edited. Last in the transaction, since its capture event takes the
 * stream head, which comes after every job lock.
 */
async function relabel(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  work: WorkRow,
  label: string,
) {
  const wrote = await recordLotLabel(
    client,
    { config, batchId: work.batchId, sessionId: work.attemptId },
    work.lotId,
    label,
  )
  const lot = snapshot.lots.find((candidate) => candidate.id === work.lotId)
  return !wrote && lot && lot.label !== label ? label : undefined
}

/** Whether the work still builds on the lot's identity: its revision and Examine's base hold. */
async function stillBuildsOn(client: PoolClient, row: MatchRow, work: WorkRow) {
  if (row.identityRevision !== work.baseRevision) {
    return false
  }
  // Capture rebound the lot since Match last saw it: what the work identified may be another
  // Part's now, so it waits for no one and is superseded.
  const binding = await currentBinding(client, row.lotId)
  if (!sameBinding(binding, row.binding) || !sameBinding(binding, work.binding)) {
    return false
  }
  // What the lot is must still be current, an amendment itself included: a note it cites replaced
  // since makes it stale. A match note's keys stand when its own output goes stale, as they do
  // once merged.
  const current = await pinnedIdentityCurrent(client, [
    ...pinsOf(decodeIdentity(row)),
    ...(work.kind === 'amendment' ? [work.proposalId] : []),
  ])
  return current && !(await reliesOnMovedOutcome(client, [work.proposalId]))
}

/**
 * Applies one piece of pending identity work in an app-owned transaction on the `agent_writer`
 * connection, under the capture and Match locks: superseded when anyone else changed the lot's
 * identity first (the proposal goes stale and its session is told the current revision), applied
 * otherwise, with any resulting search request committed in the same transaction for the API's
 * sweep to run. Settles once; a retry after a crash finds it settled or applies it then.
 */
export async function applyIdentityWork(
  client: PoolClient,
  config: ProcessingConfig,
  proposalId: string,
) {
  const found = await selectIdentityWork(client, proposalId)
  const work = found[0]
  if (!work) {
    return undefined
  }
  const capture = await lockCaptureForInputSettlement(client, config, work.batchId)
  const snapshot = capture.snapshot
  // The lot row with the other Capture heads, before any job lock a notice takes.
  await lockLot(client, work.lotId)
  const row = await lockMatch(client, work.lotId)
  const settled = await selectWorkSettlement(client, proposalId)
  if (settled.length) {
    return undefined
  }
  const live = snapshot.lots.some((lot) => lot.id === work.lotId && !lot.retired)
  if (!row || !live || snapshot.archived) {
    await settleWork(client, work, 'superseded', row?.identityRevision ?? work.baseRevision)
    return 'superseded' as const
  }
  if (!(await stillBuildsOn(client, row, work))) {
    await addSupersededStale(client, proposalId)
    await settleWork(client, work, 'superseded', row.identityRevision)
    await tellIdentity(
      client,
      snapshot,
      work.lineageId,
      work.lotId,
      work.baseRevision,
      row.identityRevision,
      [],
      {
        origin: { by: 'app' },
        proposalId: work.proposalId,
        reason:
          "The lot's identity changed before your proposal could be applied, so it wasn't: read your brief and publish again against the current revision.",
      },
    )
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: work.batchId })
    return 'superseded' as const
  }
  const value = await proposalOf(client, proposalId)
  const outcome =
    work.kind === 'amendment'
      ? await applyAmendmentValue(client, config, snapshot, row, work, value)
      : await applyNote(client, row, work, value)
  if (outcome.settlement === 'merged' && outcome.revision !== work.baseRevision) {
    const amendment = value as ResearchIdentityV1Dto
    const fields = amendedFields(amendment)
    // The session builds its next amendment on the revision it is told here.
    await tellIdentity(
      client,
      snapshot,
      work.lineageId,
      work.lotId,
      work.baseRevision,
      outcome.revision,
      fields,
      {
        origin: { by: 'session', attemptId: work.attemptId },
        proposalId: work.proposalId,
        reason: `Your amendment was merged into the lot's identity: ${amendment.summary}`,
      },
    )
    const lead = await leadLineage(client, work.batchId)
    if (lead) {
      await tellIdentity(
        client,
        snapshot,
        lead,
        work.lotId,
        work.baseRevision,
        outcome.revision,
        fields,
        {
          origin: { by: 'session', attemptId: work.attemptId },
          proposalId: work.proposalId,
          reason: `Research amended a lot's identity: ${amendment.summary}`,
        },
      )
    }
  }
  // The merge can bring an amendment's identity into force. Before `relabel`, which takes the stream.
  await valueNotices(client, config, { capture: snapshot, lotIds: [work.lotId] })
  const suggestion =
    'label' in outcome && outcome.label
      ? await relabel(client, config, snapshot, work, outcome.label)
      : undefined
  await settleWork(client, work, outcome.settlement, outcome.revision, {
    ...(suggestion ? { labelSuggestion: suggestion } : {}),
    ...(outcome.questionId ? { questionId: outcome.questionId } : {}),
  })
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: work.batchId })
  return outcome.settlement
}

async function applyAmendmentValue(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow,
  work: WorkRow,
  value: unknown,
): Promise<{ settlement: Settlement; revision: bigint; label?: string; questionId?: string }> {
  validate('ResearchIdentityV1', value)
  return applyAmendment(client, config, snapshot, row, work, value as ResearchIdentityV1Dto)
}

/**
 * A full-mode proposal's match notes add keys to the lot's search, without changing what the lot
 * is. A lot still awaiting its first identify-mode amendment isn't searched for an alias.
 */
async function applyNote(
  client: PoolClient,
  row: MatchRow,
  work: WorkRow,
  value: unknown,
): Promise<{ settlement: Settlement; revision: bigint; label?: string; questionId?: string }> {
  validate('ResearchV1', value)
  const identity = decodeIdentity(row)
  if (row.state === 'identifying' && !identity.amendments?.length) {
    return { settlement: 'ignored', revision: row.identityRevision }
  }
  const noted = withNote(identity, work.proposalId)
  const { keys, coreKeys } = await searchKeysOf(
    client,
    noted,
    await operatorKeysOf(client, row.lotId, identity),
  )
  const added = noteKeys((value as ResearchV1Dto).match_notes, undefined)
  if (!added.length) {
    return { settlement: 'ignored', revision: row.identityRevision }
  }
  const requested = await requestSearch(client, {
    batchId: row.batchId,
    lotId: row.lotId,
    identity: noted,
    keys,
    coreKeys,
    reason: 'note',
    asker: await workJob(client, work),
  })
  return { settlement: 'merged', revision: requested.identityRevision }
}

/** One or more pieces of identity work failed in a pass; each stays pending for the next. */
export class IdentityWorkFailed extends IntakeError {
  readonly code = 'identity_work_failed'
}

/** The read of pending work, keyed apart from any proposal. */
const PENDING_READ = 'pending'

/** Each pending proposal's failure, and the pending read's, kept until that work goes through. */
export type IdentityWorkRuns = KeyedFailureRun

export function identityWorkRuns(): IdentityWorkRuns {
  return keyedFailureRun({
    failed: 'identity_work_retrying',
    recovered: 'identity_work_recovered',
  })
}

/**
 * The session worker's writer loop: applies the pending identity work of this actor, target and
 * context, oldest first, each in its own transaction. A piece that fails is left pending for the
 * next pass. With `runs`, each piece's failure is recorded under its proposal and recovered only
 * when that piece goes through; without, `IdentityWorkFailed` is thrown after the rest have had
 * their turn, with every failure of the pass as its cause.
 */
export async function applyPendingIdentityWork(
  pool: Pool,
  config: ProcessingConfig,
  limit = IDENTITY_WORK_LIMIT,
  runs?: IdentityWorkRuns,
) {
  const pending = await selectPendingProposals(
    pool,
    config.actorId,
    config.targetId,
    config.targetContextId,
    limit,
  ).catch((error: unknown) => {
    const failure = new IdentityWorkFailed('identity_work_failed', { cause: error })
    if (!runs) {
      throw failure
    }
    runs.failed(PENDING_READ, { error: failure })
    return undefined
  })
  if (!pending) {
    return []
  }
  runs?.succeeded(PENDING_READ)
  const outcomes: string[] = []
  const failures: unknown[] = []
  for (const work of pending.rows) {
    try {
      const outcome = await transaction(pool, (client) =>
        applyIdentityWork(client, config, work.proposal_id),
      )
      if (outcome) {
        outcomes.push(outcome)
      }
      // TODO(#814): a proposal another sweep settled first still counts as recovered.
      runs?.succeeded(work.proposal_id, { proposal_id: work.proposal_id })
    } catch (error) {
      const failure = new IdentityWorkFailed('identity_work_failed', {
        cause: error,
        context: { proposal_id: work.proposal_id },
      })
      if (runs) {
        runs.failed(work.proposal_id, { error: failure })
      } else {
        failures.push(failure)
      }
    }
  }
  if (failures.length === 1) {
    throw failures[0]
  }
  if (failures.length > 1) {
    throw new IdentityWorkFailed('identity_work_failed', {
      cause: new AggregateError(failures, 'identity_work_failed'),
    })
  }
  return outcomes
}
