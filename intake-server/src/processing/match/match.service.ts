import type { Pool, PoolClient } from 'pg'
import { staleBehind } from './amendment-currentness.service.ts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  validate,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type MatchCheckDto,
  type MatchIdentityDto,
  type MatchKeyDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, idempotent, sha256 } from '#/db/authority.ts'
import { lockCaptureForInputs } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { commandScope } from '#/processing/scope.service.ts'
import { pinnedIdentityCurrent, stableIdentityOf } from '#/processing/stable-identity.service.ts'
import {
  choiceChanged,
  chosenPartPk,
  recordOperatorChoice,
  recordOwnParts,
} from './choice.service.ts'
import {
  correctedIdentity,
  correctionStands,
  followCorrections,
  recordIdentityCorrections,
} from './correction.service.ts'
import { answerRefusal } from './answers.service.ts'
import { contributionReleased } from './local-reads.service.ts'
import { keysOfIdentity, searchKeysOf } from './identity.service.ts'
import { operatorKeys, operatorLot } from './keys.ts'
import type { MatchResult } from './outcome.ts'
import { driftQueryLooks, type DriftLook, type DriftMemory } from './drift-memory.ts'
import { driftedLots } from './match.repository.ts'
import { streamHeads } from '#/db/stream.repository.ts'
import { matchQuestion } from './questions.ts'
import { openMatchQuestion, standingOf } from './settle.service.ts'
import {
  currentBinding,
  decodeIdentity,
  decodeRequest,
  latestOutcome,
  lockMatch,
  operatorKeysOf,
  readMatch,
  requestSearch,
  sameBinding,
  searchPending,
  standingOutcome,
  type MatchRow,
  type SearchInput,
} from './state.service.ts'
import { keptIdentifiers } from './kept-identifiers.service.ts'
import { selectRequestBytes, selectSearchResult } from './searches.repository.ts'
import { tellStaleAmendments, withoutStaleAmendments } from './stale-amendments.service.ts'
import { selectBatchQuestion, selectOpenQuestionRequest } from './questions.repository.ts'
import { updateMatchReopened } from './match.repository.ts'

/** The keys the lot's latest request searched with. */
async function requestedKeys(client: PoolClient, row: MatchRow) {
  const latest = await selectRequestBytes(client, row.lotId, row.searchGeneration.toString())
  return latest.rows[0] ? decodeRequest(latest.rows[0].request_bytes).keys : []
}

/**
 * The operator's identifiers for their lot now. A lot a decision bound to an existing Part, or
 * moved to a new one, keeps the ones it was searched with: its target changed, not what it is. Keys
 * searched under Examine's identity, before the lot lost its evidence, were never the operator's.
 */
async function operatorKeysNow(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lot: CaptureSnapshotDto['lots'][number],
  row: MatchRow | undefined,
) {
  const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
  if (row && part?.choice.mode === 'set') {
    return operatorKeysOf(client, row.lotId, decodeIdentity(row))
  }
  return (await keptIdentifiers(client, snapshot, lot, row)) ?? operatorKeys(snapshot, lot)
}

/**
 * The operator identity's next revision: the same while its keys stay the same, without Research's
 * stale amendments.
 */
async function operatorIdentity(
  client: PoolClient,
  row: MatchRow | undefined,
  keys: readonly MatchKeyDto[],
): Promise<{ identity: MatchIdentityDto; changed: boolean }> {
  if (!row) {
    return { identity: { kind: 'operator', revision: '1' }, changed: true }
  }
  const identity = decodeIdentity(row)
  const before = await requestedKeys(client, row)
  // Compared with the keys searched last, which carry any merged amendments' keys too.
  const merged = identity.kind === 'operator' ? await keysOfIdentity(client, identity, keys) : keys
  const same = canonicalRecord(before) === canonicalRecord(merged)
  if (identity.kind === 'operator' && same) {
    const current = await withoutStaleAmendments(client, identity)
    return { identity: current, changed: current !== identity }
  }
  const revision = identity.kind === 'operator' ? (BigInt(identity.revision) + 1n).toString() : '1'
  return { identity: { kind: 'operator', revision }, changed: true }
}

/** Whether what the identity's amendments are merged into is current; the operator's always is. */
async function baseCurrent(client: PoolClient, identity: MatchIdentityDto) {
  return (
    identity.kind === 'operator' || (await pinnedIdentityCurrent(client, [identity.proposal_id]))
  )
}

/**
 * What Match searches a lot with now: Examine's stable identity, or, for a lot the operator added
 * without evidence, the identifiers they confirmed. None for a lot Examine hasn't identified.
 */
async function identityNow(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  row: MatchRow | undefined,
) {
  const lot = snapshot.lots.find((candidate) => candidate.id === lotId && !candidate.retired)
  if (!lot) {
    return undefined
  }
  // An operator's correction of an Examine lot stands over Examine's identity.
  if (row && (await correctionStands(client, snapshot, lot, row))) {
    return correctedIdentity(client, snapshot, lot, row)
  }
  if (operatorLot(lot)) {
    const keys = await operatorKeysNow(client, snapshot, lot, row)
    const next = await operatorIdentity(client, row, keys)
    // The amendments merged into an unchanged operator identity add their keys.
    return { ...next, ...(await searchKeysOf(client, next.identity, keys)) }
  }
  const [stable] = await stableIdentityOf(client, snapshot.id, lotId)
  if (!stable) {
    return undefined
  }
  // Research's amendments and notes stay merged while Examine's identity is the same one, but for
  // an amendment that went stale.
  const known = row ? decodeIdentity(row) : undefined
  const identity: MatchIdentityDto =
    known?.kind === 'examine' && known.proposal_id === stable
      ? await withoutStaleAmendments(client, known)
      : { kind: 'examine', proposal_id: stable }
  return { identity, ...(await searchKeysOf(client, identity)), changed: true }
}

/**
 * Whether the lot's open question is an amendment's that takes an answer now. Asking what an answer
 * asks leaves no lot where neither an answer nor Check again is taken.
 */
async function amendmentQuestionWaits(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  row: MatchRow,
) {
  if (!row.questionId) {
    return false
  }
  const asked = (await selectOpenQuestionRequest(client, row.questionId)).rows[0]?.request_bytes
  if (!asked || decodeRequest(asked).reason !== 'amendment_question') {
    return false
  }
  const [question] = await selectBatchQuestion(client, row.questionId, batchId)
  if (!question) {
    return false
  }
  const revision = question.generation.toString()
  return !(await answerRefusal(client, config, row, question, revision, false))
}

/**
 * Requests the search `identityNow` gives. A lot that lost the evidence Examine identified it from
 * stays on the existing Part the operator put it on, as their choice of that Part, unless they
 * decided something else since, or are still to: after Decide again, while they hold the lot, or
 * once Examine identified it as something else.
 */
async function requestNow(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow | undefined,
  input: SearchInput,
) {
  const lot = snapshot.lots.find((candidate) => candidate.id === input.lotId)!
  const partPk = chosenPartPk(snapshot, lot, config)
  if (!row || !partPk || decodeIdentity(row).kind !== 'examine') {
    return requestSearch(client, input)
  }
  const outcome = await standingOutcome(client, row)
  const standing =
    outcome?.outcome.basis.kind === 'decision' && outcome.targetPartPk === partPk
      ? outcome.outcome
      : undefined
  const decided = (await latestOutcome(client, row.lotId))?.outcome.basis.kind === 'decision'
  if (row.state === 'held' || (decided && !standing)) {
    return requestSearch(client, input)
  }
  const { lotId, identity, keys, coreKeys = keys } = input
  return recordOperatorChoice(client, snapshot, {
    lotId,
    partPk,
    identity,
    keys,
    coreKeys,
    standing,
  })
}

/**
 * Check InvenTree again: a new search for each lot, from its current identity, including a lot
 * Match has never searched. A batch check skips lots with nothing to search with yet.
 */
export async function checkMatches(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  key: string,
  body: MatchCheckDto,
) {
  validate('MatchCheck', body)
  return transaction(pool, (client) =>
    idempotent(client, commandScope(config, 'match_check', batchId, key), body, async () => {
      const capture = await lockCaptureForInputs(client, config, batchId)
      const lots: { lot_id: string; generation: string }[] = []
      const several = body.lot_ids.length > 1
      for (const lotId of [...body.lot_ids].sort()) {
        const row = await lockMatch(client, lotId)
        const now = await identityNow(client, capture.snapshot, lotId, row)
        // Checking a whole batch skips a lot with nothing to search with yet (Examine's next
        // identity, or a lot never searched with no identifiers); one lot asked alone refuses.
        if (several && (!now || (!row && !now.keys.length))) {
          continue
        }
        if (!now) {
          fail('match_not_searchable', 409)
        }
        // An amendment's question waits for its answer: Check again searches nothing.
        if (row && (await amendmentQuestionWaits(client, config, batchId, row))) {
          if (several) {
            continue
          }
          fail('match_waiting', 409)
        }
        const requested = await requestNow(client, config, capture.snapshot, row, {
          batchId,
          lotId,
          identity: now.identity,
          keys: now.keys,
          coreKeys: now.coreKeys,
          reason: 'check_again',
        })
        lots.push({ lot_id: lotId, generation: requested.generation })
      }
      if (!lots.length) {
        fail('match_not_searchable', 409)
      }
      await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
      return { batch_id: batchId, lots }
    }),
  )
}

/** The latest settled search's findings, for a question asked again from them. */
async function settledResult(client: PoolClient, row: MatchRow) {
  const rows = await selectSearchResult(client, row.lotId, row.settledGeneration.toString())
  const found = rows.rows[0]
  if (
    !found?.result_bytes ||
    !found.result_digest ||
    !sha256(found.result_bytes).equals(found.result_digest)
  ) {
    return undefined
  }
  return strictJson(found.result_bytes.toString('utf8')) as MatchResult
}

/**
 * Decide again: asks the lot's question afresh from its latest settled search, so the operator
 * can change a decision. Its stages wait for the answer, as for any match question.
 */
export async function reopenMatch(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  lotId: string,
  key: string,
) {
  return transaction(pool, (client) =>
    idempotent(
      client,
      commandScope(config, 'match_reopen', batchId, key),
      { lot_id: lotId },
      async () => {
        const capture = await lockCaptureForInputs(client, config, batchId)
        const row = (await lockMatch(client, lotId)) ?? fail('not_found', 404)
        if (row.batchId !== batchId) {
          fail('not_found', 404)
        }
        if (searchPending(row) || row.state === 'question') {
          fail('match_waiting', 409)
        }
        const result = await settledResult(client, row)
        if (!result || result.searched === 'unavailable') {
          return fail('match_waiting', 409)
        }
        const standing = await standingOf(client, row)
        const basis = standing.outcome?.outcome.basis
        const kind = result.contribution
          ? 'contribution'
          : result.candidates.length
            ? 'candidates'
            : basis?.kind === 'decision' &&
                (basis.decision === 'add_stock' || basis.decision === 'fill_gaps')
              ? 'target_lost'
              : 'unresolved'
        const label = capture.snapshot.lots.find((lot) => lot.id === lotId)?.label ?? 'this lot'
        const question = matchQuestion(kind, label, result)
        const opened = await openMatchQuestion(client, row, question, row.settledGeneration)
        await updateMatchReopened(
          client,
          lotId,
          opened.revision.toString(),
          opened.id,
          'question',
          ['research', 'images'],
        )
        await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
        return {
          batch_id: batchId,
          lots: [{ lot_id: lotId, generation: row.searchGeneration.toString() }],
        }
      },
    ),
  )
}

/** How many lots one sweep looks at whose Capture binding has moved on from Match's. */
export const MATCH_DRIFT_LIMIT = 50

/** One drift scan's result: the lots searched, and whether the scan's page was full. */
export type DriftScan = { searched: string[]; pageFilled: boolean }

/**
 * Requests a search for each lot of this actor, target and context whose Capture binding is no
 * longer the one Match last searched or decided for, whatever path changed it: a relink, a draft's
 * identifiers, a Review move. Its stages wait at the gate until that search settles. So is each lot
 * whose identity has a stale amendment, without it (`withoutStaleAmendments`), and each whose open
 * question was asked for one, or for a round that is over without adding the lot.
 *
 * With a memory, a lot already looked at is left out while its batch's stream head is unchanged,
 * and the page takes the lots that have waited longest since they were last looked at or written.
 * Without one, it is a single page in `updated_at, lot_id` order: a caller that loops must keep one
 * memory across its calls, or the same unsearchable lots fill every page.
 */
export async function requestDriftedSearches(
  pool: Pool,
  config: ProcessingConfig,
  memory?: DriftMemory,
  limit = MATCH_DRIFT_LIMIT,
): Promise<DriftScan> {
  const looks = memory?.current() ?? []
  const skipping = [
    ...new Set(looks.filter((look) => look.head !== null).map((look) => look.stream_id)),
  ]
  const heads = new Map(
    skipping.length ? (await streamHeads(pool, skipping)).map((row) => [row.id, row.head]) : [],
  )
  const drifted = await driftedLots(pool, config, driftQueryLooks(looks, heads), limit)
  const byBatch = new Map<string, { streamId: string; lotIds: string[] }>()
  for (const row of drifted) {
    const batch = byBatch.get(row.batch_id) ?? { streamId: row.stream_id, lotIds: [] }
    batch.lotIds.push(row.lot_id)
    byBatch.set(row.batch_id, batch)
  }
  const searched: string[] = []
  for (const [batchId, { streamId, lotIds }] of [...byBatch].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const batch = await transaction(pool, (client) =>
      requestBatchSearches(client, config, batchId, streamId, lotIds),
    )
    memory?.record(batch.looks)
    searched.push(...batch.searched)
  }
  return { searched, pageFilled: drifted.length === limit }
}

/**
 * Looks at one batch's drifted lots under its lock, requesting a search for each it can search.
 * The stream head is read first, before any read the decisions rest on, so a commit after it
 * moves the head on and the lot is looked at again.
 */
async function requestBatchSearches(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  streamId: string,
  lotIds: readonly string[],
) {
  const [before] = await streamHeads(client, [streamId])
  if (!before) {
    throw new Error('stream_missing')
  }
  const capture = await lockCaptureForInputs(client, config, batchId)
  const looks: DriftLook[] = []
  const searched: string[] = []
  let told = false
  for (const lotId of [...lotIds].sort()) {
    looks.push({ lotId, streamId, head: before.head, lookedAt: before.at })
    const row = await lockMatch(client, lotId)
    if (!row || searchPending(row)) {
      continue
    }
    const drifted = !sameBinding(await currentBinding(client, lotId), row.binding)
    // A question left open by a search that couldn't read InvenTree has had its search.
    const questionId = row.state === 'question' ? row.questionId : null
    const stale = await staleBehind(client, { identity: decodeIdentity(row), questionId })
    const [question] = questionId ? await selectBatchQuestion(client, questionId, row.batchId) : []
    // TODO(#1764): a lot already answered as imported isn't searched again once its round is over.
    const released = question && (await contributionReleased(client, config, question))
    if (!drifted && !stale.length && !released) {
      continue
    }
    const now = await identityNow(client, capture.snapshot, lotId, row)
    if (!now || (stale.length && !(await baseCurrent(client, now.identity)))) {
      // Nothing to search with yet (Examine's next identity, say): it waits behind the rest. That
      // identity starts without the amendments, so its sessions still hear of them.
      const { identityRevision: at } = row
      told =
        (await tellStaleAmendments(client, { batchId, lotId, from: at, to: at }, stale)) || told
      continue
    }
    await requestNow(client, config, capture.snapshot, row, {
      batchId,
      lotId,
      identity: now.identity,
      keys: now.keys,
      coreKeys: now.coreKeys,
      reason: 'operator',
    })
    searched.push(lotId)
  }
  if (searched.length || told) {
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  }
  return { looks, searched }
}

/** Whether this role can read Match: a deployment whose capture role can't has no Processing. */
async function readsMatch(client: PoolClient) {
  const privilege = await client.query<{ match: boolean }>(
    "SELECT has_table_privilege('processing_match', 'SELECT') AS match",
  )
  return privilege.rows[0]?.match === true
}

/** The operator lots whose existing Part the operator chose or changed since Match bound them. */
async function undecidedChoices(
  client: PoolClient,
  config: ProcessingConfig,
  after: CaptureSnapshotDto,
  change: CaptureEditDto['change'],
) {
  const lots: string[] = []
  for (const lot of after.lots) {
    const pk = chosenPartPk(after, lot, config)
    if (pk && (await choiceChanged(client, change, lot, await readMatch(client, lot.id)))) {
      lots.push(lot.id)
    }
  }
  return lots.sort()
}

/**
 * After an operator's Capture edit: a lot they added without evidence enters Match from the
 * identifiers they confirmed, as a revisioned operator identity, whenever those change, and their
 * choice of an existing Part for it is Match's add stock decision for that Part. Any lot bound to
 * another Part than its outcome set is searched again, to be decided afresh. Examine lots given
 * their own proposed Part keep the binding Match searched (`recordOwnParts`), and an Examine lot
 * whose draft now confirms identifiers its merged identity contradicts records an operator
 * identity correction (`recordIdentityCorrections`), which follows the draft and lapses once it
 * confirms nothing (`followCorrections`). Runs in the edit's transaction, before it
 * publishes; it reads nothing remote.
 */
export function matchCaptureHooks(config: ProcessingConfig) {
  return {
    async afterEdit(
      client: PoolClient,
      after: CaptureSnapshotDto,
      change: CaptureEditDto['change'],
    ) {
      if (!(await readsMatch(client))) {
        return
      }
      const choices = await undecidedChoices(client, config, after, change)
      for (const lot of after.lots.filter(operatorLot)) {
        const row = await lockMatch(client, lot.id)
        const keys = await operatorKeysNow(client, after, lot, row)
        const chosen = choices.includes(lot.id) ? chosenPartPk(after, lot, config) : undefined
        if (chosen) {
          const identity = await operatorIdentity(client, row, keys)
          await recordOperatorChoice(client, after, {
            lotId: lot.id,
            partPk: chosen,
            identity: identity.identity,
            ...(await searchKeysOf(client, identity.identity, keys)),
          })
          continue
        }
        if (!row && !keys.length) {
          continue
        }
        const next = await operatorIdentity(client, row, keys)
        if (!next.changed) {
          continue
        }
        await requestNow(client, config, after, row, {
          batchId: after.id,
          lotId: lot.id,
          identity: next.identity,
          ...(await searchKeysOf(client, next.identity, keys)),
          reason: 'operator',
        })
      }
      // Before any correction requests a search, so it records the binding the lots keep.
      if (change.kind === 'start_part') {
        await recordOwnParts(client, after, change.lot_ids)
      }
      await recordIdentityCorrections(client, after)
      await followCorrections(client, after)
    },
  }
}
