import type { Pool, PoolClient } from 'pg'
import { DecodeError, strictJson } from '@invimport/contracts/json'
import {
  validate,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type MatchAnswerRecordDto,
  type MatchIdentityDto,
  type MatchLotDto,
  type MatchQuestionDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/db/authority.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { searchable } from './keys.ts'
import type { DecidedPart } from '#/processing/value-notices.ts'
import { identifiedLabel } from './identity.service.ts'
import { mergedIdentityOf, shownIdentity } from './operator-identity.service.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  operatorKeysOf,
  decodeRequest,
  outcomePinned,
  readMatch,
  sameBinding,
  searchPending,
  type MatchRow,
} from './state.service.ts'
import { decodeQuestionContent } from './stored-question.ts'
import { decodeMatchResult } from './stored-result.ts'
import { matchIdentityCurrent } from './validation.service.ts'
import { selectSearch } from './searches.repository.ts'
import {
  selectAnsweredQuestions,
  selectAnswers,
  selectOpenQuestions,
} from './questions.repository.ts'
import { selectBatchMatchIn, selectMatchLots } from './match.repository.ts'
import { selectLabelSuggestion } from './identity-work.repository.ts'

/** The read lists every open question (at most one per lot) and fills the rest with history. */
const MAX_READ_QUESTIONS = 200

async function searchRow(client: PoolClient, lotId: string, generation: bigint) {
  const rows = await selectSearch(client, lotId, generation)
  return rows[0]
}

/**
 * The label the latest merged amendment identified for an edited lot that kept its own, while
 * that amendment is part of the lot's identity now and the identity still gives that label.
 */
async function labelSuggestion(
  client: PoolClient,
  row: MatchRow,
  identity: MatchIdentityDto,
  snapshot: CaptureSnapshotDto | undefined,
) {
  const applied = identity.amendments ?? []
  if (!applied.length) {
    return undefined
  }
  const found = await selectLabelSuggestion(client, row.lotId, applied)
  const latest = found.rows[0]
  if (!latest) {
    return undefined
  }
  const own = await operatorKeysOf(client, row.lotId, identity)
  const now = identifiedLabel(await mergedIdentityOf(client, row, identity, own, snapshot))
  return latest.label_suggestion === now
    ? { label: latest.label_suggestion, proposal_id: latest.proposal_id }
    : undefined
}

/** One lot as Match has it: its latest request's keys and its latest settled search's findings. */
async function lotOf(
  client: PoolClient,
  row: MatchRow,
  /** Left out by a caller that doesn't read what the lot is, or reads only what agents gave. */
  snapshot?: CaptureSnapshotDto,
): Promise<MatchLotDto> {
  const requested = await searchRow(client, row.lotId, row.searchGeneration)
  const keys = requested ? decodeRequest(requested.requestBytes).keys : []
  const settled =
    row.settledGeneration > 0n
      ? await searchRow(client, row.lotId, row.settledGeneration)
      : undefined
  const result =
    settled?.resultBytes && settled.resultDigest
      ? decodeMatchResult(settled.resultBytes, settled.resultDigest)
      : undefined
  const recorded = await currentOutcome(client, row)
  // Capture rebound the lot since Match saw it: it waits for the search the sweep requests, and
  // what Match decided for the old binding is no longer the lot's.
  const drifted = !sameBinding(await currentBinding(client, row.lotId), row.binding)
  const outcome = drifted ? undefined : recorded
  // What Match found and decided stays as history, but nothing is offered to act on while the
  // proposals the identity rests on have gone stale (a corrected observation, say).
  const identityCurrent = await matchIdentityCurrent(client, row)
  // A target is actionable only while its outcome is pinned to the lot's identity and keys now.
  const savingChoice =
    outcome?.generation === row.searchGeneration &&
    outcome.outcome.basis.kind === 'decision' &&
    outcome.outcome.images.mode === 'waiting'
  const inForce =
    identityCurrent &&
    outcome !== undefined &&
    (savingChoice || !searchPending(row)) &&
    (await outcomePinned(
      client,
      row,
      outcome,
      savingChoice ? row.searchGeneration : row.settledGeneration,
    ))
  const target =
    inForce && outcome?.targetPartPk
      ? result?.candidates.find(
          (candidate) => candidate.kind === 'part' && candidate.part.pk === outcome.targetPartPk,
        )
      : undefined
  const onPart = result?.capture_part
  const targetName =
    target?.kind === 'part'
      ? (target.part.ipn ?? target.part.name)
      : onPart && onPart.pk === outcome?.targetPartPk
        ? (onPart.ipn ?? onPart.name)
        : undefined
  const identity = decodeIdentity(row)
  const suggestion = identityCurrent
    ? await labelSuggestion(client, row, identity, snapshot)
    : undefined
  const merged = await shownIdentity(client, row, snapshot)
  return {
    lot_id: row.lotId,
    identity,
    identity_revision: row.identityRevision.toString(),
    ...(merged.length && identityCurrent ? { merged } : {}),
    state: (searchPending(row) && !savingChoice) || drifted ? 'searching' : row.state,
    generation: row.searchGeneration.toString(),
    settled_generation: row.settledGeneration.toString() as MatchLotDto['settled_generation'],
    keys,
    searchable: searchable(keys),
    ...(result && result.searched !== 'unavailable' && !drifted ? { verdict: result.verdict } : {}),
    candidates: drifted || (savingChoice && searchPending(row)) ? [] : (result?.candidates ?? []),
    ...(result?.contribution && !drifted ? { contribution: result.contribution } : {}),
    ...(outcome ? { outcome: outcome.outcome } : {}),
    ...(inForce && outcome?.targetPartPk
      ? {
          target: {
            part_pk: outcome.targetPartPk,
            name: targetName ?? `Part ${outcome.targetPartPk}`,
          },
        }
      : {}),
    waits: drifted ? ['research', 'images'] : row.waits,
    ...(row.questionId ? { question_id: row.questionId } : {}),
    ...(suggestion ? { label_suggestion: suggestion } : {}),
    ...(settled?.settledAt ? { searched_at: settled.settledAt.toISOString() } : {}),
    ...(outcome?.outcome.basis.kind === 'decision'
      ? { decided_at: outcome.recordedAt.toISOString() }
      : {}),
  }
}

async function questionsOf(client: PoolClient, batchId: string): Promise<MatchQuestionDto[]> {
  // Every open question first, since each holds its lot, then the newest of the rest.
  const open = await selectOpenQuestions(client, batchId)
  const closed = await selectAnsweredQuestions(
    client,
    batchId,
    Math.max(0, MAX_READ_QUESTIONS - open.length),
  )
  const rows = [...open, ...closed].sort(
    (a, b) => b.askedAt.getTime() - a.askedAt.getTime() || a.id.localeCompare(b.id),
  )
  const answers = rows.length
    ? await selectAnswers(
        client,
        rows.map((row) => row.id),
      )
    : []
  return rows.reverse().map((row) => {
    const content = decodeQuestionContent(row)
    const answer = answers.find((item) => item.questionId === row.id)
    let record: MatchAnswerRecordDto | undefined
    if (answer) {
      if (!sha256(answer.answerBytes).equals(answer.answerDigest)) {
        throw new DecodeError('match_answer_corrupt')
      }
      record = strictJson(answer.answerBytes.toString('utf8')) as MatchAnswerRecordDto
    }
    return {
      id: row.id,
      lot_id: row.lotId,
      revision: row.generation.toString(),
      state: row.state,
      kind: row.kind,
      title: content.title,
      reason: content.reason,
      steps: content.steps,
      keys: content.keys,
      candidates: content.candidates,
      notes: content.notes,
      ...(content.contribution ? { contribution: content.contribution } : {}),
      asked_at: row.askedAt.toISOString(),
      ...(record ? { answer: record } : {}),
    }
  })
}

/** A batch's Match step, read in one repeatable-read snapshot. */
export async function readBatchMatch(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
): Promise<BatchMatchDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const capture = await captureInTransaction(client, config, batchId)
    return batchMatchIn(client, capture.snapshot)
  })
}

/**
 * A batch's Match step in the caller's transaction, for this capture snapshot: a caller that
 * reads other state beside it takes them all in one repeatable-read snapshot.
 */
export async function batchMatchIn(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
): Promise<BatchMatchDto> {
  const batchId = snapshot.id
  const rows = await selectBatchMatchIn(client, batchId)
  // A lot Review retired is gone: its Match state isn't listed and its questions read superseded.
  const retired = new Set(snapshot.lots.filter((lot) => lot.retired).map((lot) => lot.id))
  const lots: MatchLotDto[] = []
  for (const row of rows.filter((item) => !retired.has(item.lotId))) {
    lots.push(await lotOf(client, row, snapshot))
  }
  const read: BatchMatchDto = {
    batch_id: batchId,
    capture_revision: snapshot.revision,
    lots,
    questions: (await questionsOf(client, batchId)).map((question) =>
      retired.has(question.lot_id) && question.state === 'open'
        ? { ...question, state: 'superseded' as const }
        : question,
    ),
  }
  validate('BatchMatch', read)
  return read
}

/**
 * The Match state of one lot, or of every lot of the batch when none is named. With `snapshot`, an
 * identity of Examine's has what the lot's draft confirms put over it. Without, it is what the
 * agents gave, which an operator's edit is compared with.
 */
export async function readMatchLots(
  client: PoolClient,
  batchId: string,
  lotId: string | null,
  snapshot?: CaptureSnapshotDto,
) {
  const rows = await selectMatchLots(client, batchId, lotId)
  const lots: MatchLotDto[] = []
  for (const row of rows) {
    lots.push(await lotOf(client, row, snapshot))
  }
  return lots
}

/** A settled search's identity for one Part, or nothing when it listed none. */
async function listedIdentity(
  client: PoolClient,
  lotId: string,
  generation: bigint,
  partPk: string,
) {
  const row = await searchRow(client, lotId, generation)
  if (!row?.resultBytes || !row.resultDigest) {
    return undefined
  }
  const result = decodeMatchResult(row.resultBytes, row.resultDigest)
  return result.part_identities?.find((item) => item.part_pk === partPk)
}

/**
 * The lot's Match decision in force, with its Part's MPN and maker as the latest settled search
 * listed them, or else the search it was decided from. Undefined for a lot with no decision.
 */
export async function decidedPartOf(
  client: PoolClient,
  lotId: string,
): Promise<DecidedPart | undefined> {
  const row = await readMatch(client, lotId)
  const recorded = row && (await currentOutcome(client, row))
  if (!recorded || recorded.outcome.basis.kind !== 'decision') {
    return undefined
  }
  const partPk = recorded.targetPartPk
  const identity = partPk
    ? ((await listedIdentity(client, lotId, row.settledGeneration, partPk)) ??
      (await listedIdentity(client, lotId, recorded.generation, partPk)))
    : undefined
  return {
    decision: recorded.outcome.basis.decision,
    targetPartPk: partPk,
    ...(identity ? { identity } : {}),
  }
}

/**
 * The existing Part a lot's Match decision fills what's missing on, with the key parameter
 * templates its latest settled search found missing; undefined for any other lot.
 */
export async function fillTargetOf(client: PoolClient, lotId: string) {
  const row = await readMatch(client, lotId)
  if (!row) {
    return undefined
  }
  const lot = await lotOf(client, row)
  const basis = lot.outcome?.basis
  if (basis?.kind !== 'decision' || basis.decision !== 'fill_gaps' || !lot.target) {
    return undefined
  }
  const partPk = lot.target.part_pk
  const candidate = lot.candidates.find((item) => item.kind === 'part' && item.part.pk === partPk)
  const missing =
    candidate?.kind === 'part'
      ? candidate.missing.flatMap((item) => (item.kind === 'parameter' ? [item.template] : []))
      : []
  return { partPk, missingTemplates: missing }
}

/**
 * The existing Part an add stock or fill what's missing decision in force targets for the lot,
 * with the stock locations its latest settled search read: what Review may propose for it.
 */
export async function locationProposalOf(client: PoolClient, lotId: string) {
  const row = await readMatch(client, lotId)
  if (!row) {
    return undefined
  }
  const lot = await lotOf(client, row)
  const basis = lot.outcome?.basis
  const adds = basis?.kind === 'decision' && basis.decision !== 'new_part'
  if (!adds || basis.decision === 'already_imported' || !lot.target) {
    return undefined
  }
  const partPk = lot.target.part_pk
  const candidate = lot.candidates.find((item) => item.kind === 'part' && item.part.pk === partPk)
  const locations = candidate?.kind === 'part' ? (candidate.stock_locations ?? []) : []
  return { partPk, locationPks: locations.map((location) => location.pk) }
}
