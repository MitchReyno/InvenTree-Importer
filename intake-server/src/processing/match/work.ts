import type { MatchLotDto, MatchQuestionDto, MatchWorkDto } from '@invimport/contracts'

/** The stages a lot's Match work can belong to. */
export type MatchOwningStage = 'examine' | 'research'

/** A job as both reads list it: its subject, stage and current state. */
export type MatchWorkJob = { subject_id: string | null; stage: string; state: string }

type MatchWorkLot = Pick<MatchLotDto, 'lot_id' | 'state' | 'waits'>

type MatchWorkQuestion = Pick<MatchQuestionDto, 'lot_id' | 'state'>

/** A Research job in one of these hasn't run yet: it waits to be claimed or for a slot. */
const NOT_YET_RUN = new Set(['queued', 'waiting_for_capacity', 'unclaimed'])

/**
 * Whether a lot's Match has settled: a clear verdict or the operator's decision. The one place
 * that says so, so a later kind of settled answer extends it here.
 */
export function matchSettled(state: MatchLotDto['state'] | undefined) {
  return state === 'clear' || state === 'decided'
}

/**
 * The stage a lot's Match belongs to: Examine until the lot's Research has run, then Research. A
 * lot Match is identifying is Research's own work.
 */
export function matchOwningStage(
  lot: Pick<MatchLotDto, 'lot_id' | 'state'>,
  jobs: readonly MatchWorkJob[],
): MatchOwningStage {
  if (lot.state === 'identifying') {
    return 'research'
  }
  const researchRan = jobs.some(
    (job) =>
      job.subject_id === lot.lot_id && job.stage === 'research' && !NOT_YET_RUN.has(job.state),
  )

  return researchRan ? 'research' : 'examine'
}

function emptyStageWork(): MatchWorkDto['examine'] {
  return { questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
}

/**
 * A batch's Match work for the activity popover: each live lot's searches, failed searches, open
 * questions and unsettled Match under the stage that owns it, and the lots whose Research or Images
 * wait on it. A live lot with no Match row yet is unsettled under Examine.
 */
export function matchWork(sources: {
  lots: readonly MatchWorkLot[]
  questions: readonly MatchWorkQuestion[]
  jobs: readonly MatchWorkJob[]
  liveLotIds: ReadonlySet<string>
}): MatchWorkDto {
  const work: MatchWorkDto = {
    examine: emptyStageWork(),
    research: emptyStageWork(),
    held_lots: 0,
  }
  const lotById = new Map(sources.lots.map((lot) => [lot.lot_id, lot]))

  for (const lotId of sources.liveLotIds) {
    const lot = lotById.get(lotId)
    if (!lot) {
      work.examine.unsettled += 1
      continue
    }
    if (matchSettled(lot.state)) {
      continue
    }
    const own = work[matchOwningStage(lot, sources.jobs)]
    own.unsettled += 1
    if (lot.state === 'searching') {
      own.searching += 1
    }
    if (lot.state === 'unavailable') {
      own.unavailable += 1
    }
    if (lot.waits.length > 0) {
      work.held_lots += 1
    }
  }

  for (const question of sources.questions) {
    const lot = lotById.get(question.lot_id)
    const live = sources.liveLotIds.has(question.lot_id)
    if (question.state !== 'open' || !lot || !live) {
      continue
    }
    work[matchOwningStage(lot, sources.jobs)].questions += 1
  }

  return work
}
