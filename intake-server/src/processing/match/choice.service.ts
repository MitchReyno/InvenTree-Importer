import type { PoolClient } from 'pg'
import type {
  CaptureEditDto,
  CaptureSnapshotDto,
  MatchIdentityDto,
  MatchKeyDto,
  MatchOutcomeDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { confirmsMergedIdentity } from './correction.service.ts'
import { operatorLot, selectedPartPk } from './keys.ts'
import { coveredOf, type MatchStanding } from './outcome.ts'
import { closeQuestion, recordOutcome, skippedStages, tellOutcome } from './settle.service.ts'
import {
  currentBinding,
  decodeIdentity,
  lockMatch,
  requestSearch,
  standingOutcome,
  type MatchRow,
  type SearchInput,
} from './state.service.ts'
import { updateMatchDecided } from './match.repository.ts'
import { insertOwnPart } from './outcomes.repository.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/** Saving an existing Part skips Research. Images waits for the committed choice's detail read. */
export const CHOSEN_MODES: Pick<MatchOutcomeDto, 'research' | 'images'> = {
  research: { stage: 'research', mode: 'skipped' },
  images: { stage: 'images', mode: 'waiting' },
}

/**
 * The existing InvenTree Part an operator lot's Part subject selects in the current target
 * context, which the operator's choice decides; none for Examine's lots, a draft or another
 * context.
 */
export function chosenPartPk(
  snapshot: CaptureSnapshotDto,
  lot: Lot,
  config: ProcessingConfig,
): string | undefined {
  return operatorLot(lot) ? selectedPartPk(snapshot, lot, config.targetContextId) : undefined
}

/** Whether an edit sets this lot's Part, or the existing Part its Part subject selects. */
function editSetsPart(change: CaptureEditDto['change'], lot: Lot) {
  if (change.kind === 'lot') {
    return change.id === lot.id && change.part_subject_id !== undefined
  }
  if (change.kind === 'part') {
    return change.id === lot.part_subject_id && change.choice !== undefined
  }
  return change.kind === 'add_lot'
}

/** Whether an edit names this lot or its Part subject, as adding another lot doesn't. */
function editsLotsPart(change: CaptureEditDto['change'], lot: Lot) {
  return change.kind !== 'add_lot' && editSetsPart(change, lot)
}

/**
 * Whether this edit is the operator choosing an existing Part for the lot: it sets the lot's Part
 * or its Part subject's choice, and Capture's binding now differs from the one Match recorded, or
 * Match is asking about the lot and the edit is this lot's, or Match hasn't seen it. Any other edit
 * records nothing, so a pending search (Check again, say) settles as requested and a decision Match
 * recorded stays.
 */
export async function choiceChanged(
  client: PoolClient,
  change: CaptureEditDto['change'],
  lot: Lot,
  row: MatchRow | undefined,
) {
  if (!row) {
    return true
  }
  if (!editSetsPart(change, lot)) {
    return false
  }
  const binding = await currentBinding(client, row.lotId)
  return (
    (row.state === 'question' && editsLotsPart(change, lot)) ||
    binding.part_subject_id !== row.binding.part_subject_id ||
    binding.part_pk !== row.binding.part_pk
  )
}

/**
 * Records the operator's choice of an existing Part for their lot as Match's add stock decision
 * in the Capture transaction. The durable request reads the selected Part after commit, before
 * Images is queued. A newer choice supersedes that request by generation.
 */
export async function recordOperatorChoice(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  input: {
    lotId: string
    partPk: string
    identity: MatchIdentityDto
    keys: readonly MatchKeyDto[]
    coreKeys: readonly MatchKeyDto[]
    operatorKeys?: readonly MatchKeyDto[]
    /** The question a decision that goes on as their choice answered. */
    questionId?: string
  },
) {
  const requested = await requestSearch(client, {
    batchId: snapshot.id,
    lotId: input.lotId,
    identity: input.identity,
    keys: input.keys,
    coreKeys: input.coreKeys,
    operatorKeys: input.operatorKeys,
    reason: 'operator_choice',
    chosenPartPk: input.partPk,
  })
  const generation = BigInt(requested.generation)
  const row = (await lockMatch(client, input.lotId))!
  await closeQuestion(client, row, 'superseded')
  const outcome = await recordOutcome(client, row, {
    basis: { kind: 'decision', decision: 'add_stock' },
    modes: CHOSEN_MODES,
    covered: coveredOf({ candidates: [] }),
    generation,
    targetPartPk: input.partPk,
    questionId: input.questionId,
  })
  const revision = BigInt(outcome.revision)
  await updateMatchDecided(client, input.lotId, revision.toString(), 'decided', ['images'])
  await tellOutcome(
    client,
    snapshot,
    input.lotId,
    row.outcomeRevision,
    revision,
    skippedStages(outcome),
  )
  return requested
}

/**
 * Whether a decision keeps the lot on this existing Part without anything to search with. One to
 * fill what's missing doesn't: only a search for the lot reads what the Part lacks.
 */
export function addsStockTo(
  standing: Pick<NonNullable<MatchStanding['outcome']>, 'outcome' | 'targetPartPk'> | undefined,
  partPk: string,
) {
  const basis = standing?.outcome.basis
  return (
    basis?.kind === 'decision' &&
    basis.decision === 'add_stock' &&
    standing?.targetPartPk === partPk
  )
}

/**
 * Requests the search of a lot for what it is now (`identityNow`). One Examine identified whose
 * photos have left has none of Examine's identifiers, so its add stock decision, if in force, goes
 * on as the operator's own choice of that Part, with what they were told when they answered. Any
 * other decision is asked again.
 */
export async function requestNow(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  row: MatchRow | undefined,
  input: SearchInput,
) {
  const lot = snapshot.lots.find((candidate) => candidate.id === input.lotId)!
  const partPk = chosenPartPk(snapshot, lot, config)
  const identified = row && decodeIdentity(row).kind === 'examine'
  const standing = partPk && identified ? await standingOutcome(client, row) : undefined
  if (!partPk || !standing || !addsStockTo(standing, partPk)) {
    return requestSearch(client, input)
  }
  const { lotId, identity, keys, coreKeys = keys, operatorKeys } = input
  return recordOperatorChoice(client, snapshot, {
    ...{ lotId, partPk, identity, keys, coreKeys },
    ...(operatorKeys ? { operatorKeys } : {}),
    ...(standing.questionId ? { questionId: standing.questionId } : {}),
  })
}

/**
 * After an operator confirms proposed Parts (`start_part`): each Examine lot whose new draft
 * confirms identifiers its merged identity already had records that draft as its own, so its
 * Capture binding stays the one Match searched (Mitch's decision, 2026-11-30). A lot whose draft
 * says otherwise records nothing: it is rebound and searched again. Caller holds the capture lock,
 * in the edit's transaction, before any Match work of the edit.
 */
export async function recordOwnParts(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lotIds: readonly string[],
) {
  for (const lotId of [...lotIds].sort()) {
    const lot = snapshot.lots.find((candidate) => candidate.id === lotId)
    if (!lot || lot.retired || !lot.part_subject_id) {
      continue
    }
    const row = await lockMatch(client, lotId)
    if (!row || !(await confirmsMergedIdentity(client, snapshot, lot))) {
      continue
    }
    await insertOwnPart(client, lotId, lot.part_subject_id, row.identityRevision.toString())
  }
}
