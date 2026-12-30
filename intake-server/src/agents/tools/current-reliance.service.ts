import type { PoolClient } from 'pg'
import type { ProcessingRelianceDto, StageProposalDto } from '@invimport/contracts'
import { anyLotRetired, changedObservation, movedLot } from '#/capture/reads.service.ts'
import { notCurrent } from '#/processing/identity-basis.service.ts'
import { reliesOnMovedOutcome } from '#/processing/match/modes.service.ts'
import { proposalCitations } from '#/processing/provenance.ts'
import { selectReplacedNote } from './evidence-reads.repository.ts'
import { refuse } from './refusal.ts'

export type ReliedSources = ProcessingRelianceDto['sources']

/**
 * A proposal relies only on what is current: no proposal already stale, every observation
 * active and at the revision it cites (not one the operator has corrected since the session read it), and every
 * lot's observation set at the version it cites. Anything else is refused as stale, so the
 * session reads its brief again and cites the current facts.
 */
export function requireCurrentReliance(client: PoolClient, proposal: StageProposalDto) {
  return requireCurrentSources(client, proposal.relies_on.sources, proposalCitations(proposal))
}

/** The same for these relied-on sources alone, with the notes among what the value cites. */
export async function requireCurrentSources(
  client: PoolClient,
  sources: ReliedSources,
  cited: ReturnType<typeof proposalCitations> = [],
) {
  const proposals: string[] = []
  const observations: { id: string; revision: string }[] = []
  const sets: { lot: string; version: string }[] = []
  for (const source of sources) {
    if (source.kind === 'proposal') {
      proposals.push(source.proposal_id)
    } else if (source.kind === 'evidence_observation') {
      observations.push({ id: source.evidence_observation_id, revision: source.revision })
    } else if (source.kind === 'observation_set') {
      sets.push({ lot: source.lot_id, version: source.version })
    }
  }
  // Stale, or resting on an identity whose lot no longer matches Capture, at any depth.
  if (proposals.length && (await notCurrent(client, proposals)).size) {
    refuse('stale', 'A relied-on proposal is no longer current; read your brief again and revise.')
  }
  // Or published under a Match outcome, identity or binding its lot has moved on from.
  if (proposals.length && (await reliesOnMovedOutcome(client, proposals))) {
    refuse('stale', 'A relied-on proposal was published under an earlier Match outcome; revise it.')
  }
  // A suggestion isn't Capture's yet and may be dismissed, so only an active observation is current.
  const changed = await changedObservation(
    client,
    observations.map((item) => item.id),
    observations.map((item) => item.revision),
  )
  if (changed.rowCount) {
    refuse(
      'stale',
      'A relied-on observation is not active at the revision cited; read your brief again and cite its current revision.',
    )
  }
  const moved = await movedLot(
    client,
    sets.map((item) => item.lot),
    sets.map((item) => item.version),
  )
  // Notes it relies on, and notes it cites anywhere in its value.
  const notes = [...sources, ...cited].flatMap((source) =>
    source.kind === 'note' ? [source.note_id] : [],
  )
  const replaced = await selectReplacedNote(client, notes)
  if (replaced.rowCount) {
    refuse(
      'stale',
      'A relied-on note was replaced; read your brief again and cite the current note.',
    )
  }
  const retired = await anyLotRetired(
    client,
    sets.map((item) => item.lot),
  )
  if (retired.rowCount) {
    refuse('stale', 'A relied-on lot was retired; read your brief again and cite current lots.')
  }
  if (moved.rowCount) {
    refuse(
      'stale',
      'A relied-on lot’s observations are not at the version cited; read your brief again and cite its current observation set.',
    )
  }
}
