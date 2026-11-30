import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  MatchIdentityDto,
  MatchKeyDto,
  MatchOutcomeDto,
} from '@invimport/contracts'
import type { LockedMediaInputs } from '#/media/locked-inputs.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { confirmsMergedIdentity } from './correction.ts'
import { operatorLot } from './keys.ts'
import { coveredOf, outcomeTarget } from './outcome.ts'
import {
  closeQuestion,
  queueWithinSavepoint,
  recordOutcome,
  settleWithoutReads,
  skippedStages,
  tellOutcome,
} from './settle.ts'
import {
  currentOutcome,
  lockMatch,
  outcomePinned,
  requestSearch,
  searchPending,
  type MatchRow,
} from './state.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/**
 * The stage modes the operator's choice of an existing Part sets: add stock skips Research, and
 * Images takes stock photos only. Match read nothing about the Part, so it doesn't ask for a Part
 * image; preparation reads the Part by PK and asks for one when it has none.
 */
const CHOSEN_MODES: Pick<MatchOutcomeDto, 'research' | 'images'> = {
  research: { stage: 'research', mode: 'skipped' },
  images: { stage: 'images', mode: 'stock', part_image: false },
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
  if (!operatorLot(lot)) {
    return undefined
  }
  const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
  if (part?.choice.mode !== 'set' || part.choice.value.model !== 'part') {
    return undefined
  }
  return part.choice.value.target_context_id === config.targetContextId
    ? part.choice.value.pk
    : undefined
}

/**
 * Whether Match already holds the lot to that Part: an outcome in force for its identity that
 * targets it, with no search pending. A decision Match recorded for it, by answer or by choice,
 * is kept.
 */
export async function choiceDecided(client: PoolClient, row: MatchRow | undefined, partPk: string) {
  if (!row || searchPending(row)) {
    return false
  }
  const outcome = await currentOutcome(client, row)
  if (!outcome || outcomeTarget(outcome) !== partPk) {
    return false
  }
  return outcomePinned(client, row, outcome)
}

/**
 * Records the operator's choice of an existing Part for their lot as Match's add stock decision
 * (Mitch's decision, 2026-11-30): a request for the lot's identity and keys, settled at once with
 * no reads, and the decision pinned to its identity revision and key digest, in the Capture
 * edit's transaction. Its stages are queued when the media could be reserved. Caller holds the
 * capture lock and the lot's media, and takes no Match lock before this.
 */
export async function recordOperatorChoice(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  input: {
    lotId: string
    partPk: string
    identity: MatchIdentityDto
    keys: readonly MatchKeyDto[]
    coreKeys: readonly MatchKeyDto[]
    media: LockedMediaInputs | undefined
  },
) {
  const requested = await requestSearch(client, {
    batchId: snapshot.id,
    lotId: input.lotId,
    identity: input.identity,
    keys: input.keys,
    coreKeys: input.coreKeys,
    reason: 'operator_choice',
  })
  const generation = BigInt(requested.generation)
  await settleWithoutReads(client, config, requested.request)
  const row = (await lockMatch(client, input.lotId))!
  await closeQuestion(client, row, 'superseded')
  const outcome = await recordOutcome(client, row, {
    basis: { kind: 'decision', decision: 'add_stock' },
    modes: CHOSEN_MODES,
    covered: coveredOf({ candidates: [] }),
    generation,
    targetPartPk: input.partPk,
  })
  const revision = BigInt(outcome.revision)
  await client.query(
    `UPDATE public.processing_match SET settled_generation=$2, state='decided', waits='{}'::text[],
       outcome_revision=$3, question_id=NULL, updated_at=now() WHERE lot_id=$1`,
    [input.lotId, generation.toString(), revision.toString()],
  )
  const decided = { ...row, settledGeneration: generation, outcomeRevision: revision }
  await queueWithinSavepoint(client, config, snapshot, input.lotId, outcome, decided, input.media)
  await tellOutcome(
    client,
    snapshot,
    input.lotId,
    row.outcomeRevision,
    revision,
    skippedStages(outcome),
  )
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
    if (!lot || lot.retired === true || !lot.part_subject_id) {
      continue
    }
    const row = await lockMatch(client, lotId)
    if (!row || !(await confirmsMergedIdentity(client, snapshot, lot))) {
      continue
    }
    await client.query(
      `INSERT INTO public.processing_match_own_part(lot_id,part_subject_id,identifiers,identity_revision)
       SELECT $1, $2, public.processing_match_part_identifiers(s.value), $3
       FROM public.capture_selection s
       WHERE s.subject_id=$2 AND s.field='choice'
       ORDER BY s.version DESC LIMIT 1
       ON CONFLICT (lot_id, part_subject_id) DO NOTHING`,
      [lotId, lot.part_subject_id, row.identityRevision.toString()],
    )
  }
}
