import type { SupportedState } from './effects-state.service.ts'
import type { StockHeldBefore } from './stock-age.ts'

/** The operator's answers for an effect nothing else can settle. None sends a write. */
const ANSWERS = ['name_record', 'settle_not_made', 'keep_as_found'] as const
export type CreateAnswer = (typeof ANSWERS)[number]

export function isCreateAnswer(kind: unknown): kind is CreateAnswer {
  return (ANSWERS as readonly unknown[]).includes(kind)
}

/** One answer as the operator gave it. */
export type GivenAnswer =
  | { kind: 'name_record' | 'keep_as_found'; remotePk: string }
  /** `shownPks` are the matching stock items the operator was shown and says aren't the one. */
  | { kind: 'settle_not_made'; shownPks: readonly string[] }

/** What the latest check of an unknown effect read, when it didn't match. */
export interface RecordCheck {
  /** The read that showed it, which `record_kept_as_found` names. */
  intentId: string
  remotePk: string
  /**
   * `differs`: a record of the effect's kind, on its own Part or item. `elsewhere`: on another.
   * `older`: stock proven older than the send. `missing`: InvenTree answered 404.
   */
  found: 'differs' | 'elsewhere' | 'older' | 'missing' | 'unreadable'
  /** The sent fields the record holds other values for. */
  fields: string[]
}

/** A stock item equal to what a lost create sent, which nothing proves isn't that create's. */
export interface MatchingStock {
  pk: string
  quantity: string
  location: string | null
  batch: string
  /** InvenTree's own creation time as it gave it, in its own unnamed zone. */
  created: string
}

/** What the operator's answers for an unknown effect depend on, derived from the journal. */
export interface AnswerFacts {
  sentAt: Date
  check: RecordCheck | null
  /** Items the latest "nothing was made" found that contradict it. */
  matchingStock: MatchingStock[]
  /** Items that answer, or one before it, already ruled out. */
  ruledOut: string[]
  /** That answer's stock reads didn't finish, so it settled nothing. */
  stockUnread: boolean
  heldBefore: StockHeldBefore
}

export type AnswerState = Pick<
  SupportedState,
  'kind' | 'certainty' | 'remotePks' | 'conflict' | 'answerFacts'
>

/** How long a create is given to finish in InvenTree before it can be said to have made nothing. */
const NOT_MADE_WAIT_MS = 5 * 60_000

/**
 * Whether an effect may have made a record that nothing names. An update, link or tags step always
 * has the record it was sent to (`withWriteTarget`).
 */
export function recordLost({ certainty, remotePks, conflict }: AnswerState) {
  return certainty === 'unknown' && remotePks.length === 0 && !conflict
}

/** From when "nothing was made" is accepted. */
export function notMadeFrom(facts: Pick<AnswerFacts, 'sentAt'>) {
  return new Date(facts.sentAt.getTime() + NOT_MADE_WAIT_MS)
}

/**
 * Whether an effect takes this answer now. Review's offer, recovery selection, the runner and
 * apply all ask this.
 */
export function answerOffered(state: AnswerState, answer: CreateAnswer, now: Date) {
  const facts = state.answerFacts
  if (!facts) {
    return false
  }
  switch (answer) {
    case 'name_record':
      return recordLost(state)
    case 'settle_not_made':
      return recordLost(state) && now >= notMadeFrom(facts)
    case 'keep_as_found':
      return state.certainty === 'unknown' && !state.conflict && facts.check?.found === 'differs'
  }
}

interface CheckingRecovery {
  kind: string
  remotePk: string | null
}

/** Whether a recovery only reads one record and compares it: the effect's own, or one named. */
export function checksRecord(recovery: Pick<CheckingRecovery, 'kind'> | undefined) {
  return recovery?.kind === 'verify_effect' || recovery?.kind === 'name_record'
}

/** The record a check reads and the create it is checked against, or null when nothing names one. */
export function recordToCheck(
  state: Pick<SupportedState, 'remotePks' | 'createIntentId'>,
  recovery: CheckingRecovery | undefined,
) {
  const own = state.remotePks.length === 1 ? state.remotePks[0] : null
  const remotePk = recovery?.kind === 'name_record' ? recovery.remotePk : own
  return remotePk !== null && state.createIntentId
    ? { remotePk, createIntentId: state.createIntentId }
    : null
}
