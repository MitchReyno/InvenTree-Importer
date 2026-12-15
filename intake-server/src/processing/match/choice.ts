import type { PoolClient } from 'pg'

import type {
  CaptureEditDto,
  CaptureSnapshotDto,
  MatchIdentityDto,
  MatchKeyDto,
  MatchOutcomeDto,
} from '@invimport/contracts'

import type { ProcessingConfig } from '#/processing/attempts.service.ts'

import { confirmsMergedIdentity } from './correction.ts'
import { operatorLot } from './keys.ts'
import { coveredOf } from './outcome.ts'
import { closeQuestion, recordOutcome, skippedStages, tellOutcome } from './settle.ts'
import { currentBinding, lockMatch, requestSearch, type MatchRow } from './state.ts'

type Lot = CaptureSnapshotDto['lots'][number]

/** Saving an existing Part skips Research. Images waits for the committed choice's detail read. */
const CHOSEN_MODES: Pick<MatchOutcomeDto, 'research' | 'images'> = {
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

/**
 * Whether this edit is the operator choosing an existing Part for the lot: it sets the lot's Part
 * or its Part subject's choice, and Capture's binding now differs from the one Match recorded
 * (or Match hasn't seen the lot). Any other edit records nothing, so a pending search (Check
 * again, say) settles as requested and a decision Match recorded stays.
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
  },
) {
  const requested = await requestSearch(client, {
    batchId: snapshot.id,
    lotId: input.lotId,
    identity: input.identity,
    keys: input.keys,
    coreKeys: input.coreKeys,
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
  })
  const revision = BigInt(outcome.revision)
  await client.query(
    `UPDATE public.processing_match SET state='decided', waits=ARRAY['images']::text[],
       outcome_revision=$2, question_id=NULL, updated_at=now() WHERE lot_id=$1`,
    [input.lotId, revision.toString()],
  )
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
