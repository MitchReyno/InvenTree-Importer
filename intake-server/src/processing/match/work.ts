import type { PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { answerRefusal } from './answers.ts'
import { processingMatches, processingMatchQuestions } from './schema.ts'
import type { MatchLotDto, MatchQuestionDto, MatchWorkDto } from '@invimport/contracts'

/** The stages a lot's Match work can belong to. */
export type MatchOwningStage = 'examine' | 'research'

/** A job as both reads list it: its subject, stage and current state. */
export type MatchWorkJob = { subject_id: string | null; stage: string; state: string }

type MatchWorkLot = Pick<MatchLotDto, 'lot_id' | 'state' | 'waits'> &
  Partial<Pick<MatchLotDto, 'question_id'>>

type MatchWorkQuestion = Pick<MatchQuestionDto, 'lot_id' | 'state'>

/**
 * Whether a lot's Match has settled: a clear verdict or the operator's decision. The one place
 * that says so, so a later kind of settled answer extends it here.
 */
export function matchSettled(state: MatchLotDto['state'] | undefined) {
  return state === 'clear' || state === 'decided'
}

/**
 * The batch's lots whose Match belongs to Research: Research has been claimed for them at least
 * once, or Match has routed them to Research to identify. Both are kept in history (attempt
 * membership survives a requeue; outcomes are never rewritten), so a lot never goes back to Examine.
 */
export async function researchOwnedLots(client: PoolClient, batchId: string) {
  const rows = await client.query<{ lot_id: string }>(
    `SELECT DISTINCT j.subject_id AS lot_id FROM public.processing_job j
     WHERE j.batch_id=$1 AND j.stage='research' AND j.subject_id IS NOT NULL
       AND (EXISTS (SELECT 1 FROM public.processing_attempt_lot m WHERE m.job_id=j.id)
         OR EXISTS (SELECT 1 FROM public.processing_attempt a
                    WHERE a.job_id=j.id AND a.state NOT IN ('queued','waiting_for_capacity')))
     UNION
     SELECT DISTINCT o.lot_id FROM public.processing_match_outcome o
     JOIN public.processing_match m ON m.lot_id=o.lot_id
     WHERE m.batch_id=$1 AND convert_from(o.outcome_bytes,'UTF8')::jsonb #>> '{basis,kind}' = 'identify'`,
    [batchId],
  )

  return new Set(rows.rows.map((row) => row.lot_id))
}

/**
 * The stage a lot's Match belongs to: Examine until the lot's Research has run, then Research. A
 * lot Match is identifying is Research's own work.
 */
export function matchOwningStage(
  lot: Pick<MatchLotDto, 'lot_id' | 'state'>,
  researchOwned: ReadonlySet<string>,
): MatchOwningStage {
  if (lot.state === 'identifying' || researchOwned.has(lot.lot_id)) {
    return 'research'
  }

  return 'examine'
}

function emptyStageWork(): MatchWorkDto['examine'] {
  return { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
}

const SUCCESSORS = ['research', 'images'] as const

/**
 * Whether Match holds a lot's successor stage, as the claim gate does for its main reasons: an
 * unsettled Match (a pending search, a question, Something else, a failed search, or no Match yet)
 * holds both, identifying holds only Images, and a settled lot holds the stages it still waits on.
 */
function holdsStage(lot: MatchWorkLot | undefined, stage: (typeof SUCCESSORS)[number]) {
  if (!lot) {
    return true
  }
  if (lot.state === 'identifying') {
    return stage === 'images' || lot.waits.includes(stage)
  }

  return !matchSettled(lot.state) || lot.waits.includes(stage)
}

/**
 * The live lots Match holds each successor stage for, as the claim gate does. A held lot's job can
 * be left waiting after its group's turn ends; the stage counts read it as held, not as an agent
 * waiting on the operator.
 */
export function matchHeldLots(sources: {
  lots: readonly MatchWorkLot[]
  liveLotIds: ReadonlySet<string>
}): Record<(typeof SUCCESSORS)[number], ReadonlySet<string>> {
  const lotById = new Map(sources.lots.map((lot) => [lot.lot_id, lot]))

  const held = (stage: (typeof SUCCESSORS)[number]) =>
    new Set([...sources.liveLotIds].filter((id) => holdsStage(lotById.get(id), stage)))

  return { research: held('research'), images: held('images') }
}

/**
 * Whether a lot's Match waits on the operator's choice: a question they can answer now, or
 * Something else. A question Match can't take an answer for yet waits on Match, not on them.
 */
function waitsOnChoice(lot: MatchWorkLot | undefined, answerable: ReadonlySet<string>) {
  return (lot?.state === 'question' && answerable.has(lot.lot_id)) || lot?.state === 'held'
}

/**
 * A batch's Match work for the activity popover, from one snapshot of its lots, jobs and Match:
 * each live lot's searches, failed searches, unsettled Match and answerable questions under the
 * stage that owns it, every open question as the Match read lists it (as the heading counts them), and, per successor stage,
 * the live lots it hasn't finished that Match holds it for, split by whether they wait on the
 * operator's choice. A live lot with no Match row yet is unsettled under Examine.
 */
export function matchWork(sources: {
  lots: readonly MatchWorkLot[]
  questions: readonly MatchWorkQuestion[]
  jobs: readonly MatchWorkJob[]
  researchOwned: ReadonlySet<string>
  /** The lots whose open question the operator can answer now, as the answer command checks. */
  answerable: ReadonlySet<string>
  liveLotIds: ReadonlySet<string>
}): MatchWorkDto {
  const work: MatchWorkDto = {
    examine: emptyStageWork(),
    research: emptyStageWork(),
    open_questions: 0,
    held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
  }
  const lotById = new Map(sources.lots.map((lot) => [lot.lot_id, lot]))

  const finished = (lotId: string, stage: string) =>
    sources.jobs.some(
      (job) => job.subject_id === lotId && job.stage === stage && job.state === 'ready',
    )

  for (const lotId of sources.liveLotIds) {
    const lot = lotById.get(lotId)
    for (const stage of SUCCESSORS) {
      if (holdsStage(lot, stage) && !finished(lotId, stage)) {
        work.held[stage][waitsOnChoice(lot, sources.answerable) ? 'choice' : 'other'] += 1
      }
    }
    if (!lot) {
      work.examine.unsettled += 1
      continue
    }
    if (matchSettled(lot.state)) {
      continue
    }
    const own = work[matchOwningStage(lot, sources.researchOwned)]
    own.unsettled += 1
    if (lot.state === 'searching') {
      own.searching += 1
    }
    if (lot.state === 'unavailable') {
      own.unavailable += 1
    }
  }

  for (const question of sources.questions) {
    const lot = lotById.get(question.lot_id)
    if (question.state !== 'open' || !lot) {
      continue
    }
    work.open_questions += 1
    // A question kept through a new search, or one that couldn't run, can't be answered until it
    // settles, so the row shows the search, not the question. One asked of an identity or binding
    // that has since changed waits for Match to search again.
    if (lot.state === 'question') {
      const own = work[matchOwningStage(lot, sources.researchOwned)]
      if (sources.answerable.has(lot.lot_id)) {
        own.questions += 1
      } else {
        own.waiting_questions += 1
      }
    }
  }

  return work
}

/**
 * Reads and counts a `/7` batch's Match work inside the caller's snapshot, from the Match read and
 * the jobs and live lots taken in the same transaction.
 */
export async function readMatchWork(
  client: PoolClient,
  batchId: string,
  sources: Omit<Parameters<typeof matchWork>[0], 'researchOwned' | 'answerable'>,
) {
  return matchWork({
    ...sources,
    researchOwned: await researchOwnedLots(client, batchId),
    answerable: await answerableLots(client, batchId, sources.lots),
  })
}

/** The asking lots whose open question the answer command would take an answer for now. */
async function answerableLots(
  client: PoolClient,
  batchId: string,
  lots: readonly Pick<MatchLotDto, 'lot_id' | 'state' | 'question_id'>[],
) {
  const answerable = new Set<string>()
  for (const lot of lots) {
    if (lot.state !== 'question' || !lot.question_id) {
      continue
    }
    const [question] = await executeDatabaseQuery(
      queryDatabase(client)
        .select()
        .from(processingMatchQuestions)
        .where(
          and(
            eq(processingMatchQuestions.id, lot.question_id),
            eq(processingMatchQuestions.batchId, batchId),
          ),
        ),
    )
    const [row] = await executeDatabaseQuery(
      queryDatabase(client)
        .select()
        .from(processingMatches)
        .where(eq(processingMatches.lotId, lot.lot_id)),
    )
    if (
      question &&
      !(await answerRefusal(client, row, question, question.generation.toString(), false))
    ) {
      answerable.add(lot.lot_id)
    }
  }
  return answerable
}
