import type {
  MatchIdentityDto,
  MatchKeyDto,
  MatchOutcomeDto,
  MatchQuestionKindDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { CHOSEN_MODES } from '#/processing/match/choice.service.ts'
import { searchable } from '#/processing/match/keys.ts'
import {
  coveredOf,
  decisionModes,
  IDENTIFY_MODES,
  nextStep,
  outcomeRecord,
  questionCoveredOf,
  type MatchResult,
  type MatchStanding,
} from '#/processing/match/outcome.ts'
import {
  matchQuestion,
  questionOptions,
  type MatchQuestionContent,
} from '#/processing/match/questions.ts'
import {
  decodeIdentity,
  keysDigest,
  sameBinding,
  searchPending,
  type MatchRequest,
  type MatchRow,
} from '#/processing/match/state.service.ts'
import { LOT, matchResult, partCandidate } from './match-results.ts'

/** What InvenTree gives a search: nothing, its one Part, or that Part since its image went. */
export type Finds = 'nothing' | 'part' | 'changed'
type Outcome = NonNullable<MatchStanding['outcome']>

/** The lot as the store keeps it. */
interface Kept {
  row: () => MatchRow
  change: (fields: Partial<MatchRow>) => void
  requests: readonly MatchRequest[]
  /** Capture's binding of the lot (`processing_match_binding`). */
  binding: () => MatchRow['binding']
  /** InvenTree's Part, which every search that finds one finds. */
  partPk: string
  /** `identityPartsCurrent` */
  current: () => boolean
}

/** `outcomeState` */
const STATES = { clear: 'clear', identify: 'identifying', decision: 'decided' } as const

/** `requestKeysDigest`: the digest of a request's core keys. */
const digestOf = ({ core_keys, keys }: MatchRequest) =>
  keysDigest(core_keys ?? keys).toString('hex')

/** `questionPinned`'s core: an identity without its match notes. */
const coreOf = ({ notes: _notes, ...core }: MatchIdentityDto) => canonicalRecord(core)

/**
 * Match's side of a lot Examine identifies: what a settled search does (`settleInTransaction`),
 * the question it opens, and what answers it takes (`answerRefusal`), by Match's own `nextStep`
 * and question options.
 */
export function examinedLotMatch(lot: Kept) {
  /** The latest outcome, and the identity revision and keys it is pinned to. */
  let recorded:
    (Outcome & { revision: bigint; keys: string; binding: MatchRow['binding'] }) | undefined
  /** The open question: an amendment's keeps the binding it was asked under. */
  let question:
    | {
        content: MatchQuestionContent
        generation: bigint
        amendment: boolean
        binding: MatchRow['binding']
      }
    | undefined
  let found: MatchResult | undefined
  /** The identity revision the Research session has been told of. */
  let known: bigint | undefined

  const requestAt = (generation: bigint) =>
    lot.requests.find((item) => item.generation === generation.toString())!
  const pending = () => searchPending(lot.row())
  const bound = () => sameBinding(lot.row().binding, lot.binding())
  const pinned = (asked: bigint, now: bigint) => {
    const [before, after] = [requestAt(asked), requestAt(now)]
    return (
      coreOf(before.identity) === coreOf(after.identity) && digestOf(before) === digestOf(after)
    )
  }

  /** The outcome in force at a generation: none while a question is open (`currentOutcome`). */
  const outcome = (generation = lot.row().settledGeneration) => {
    const stands =
      !question &&
      recorded?.revision === lot.row().identityRevision &&
      recorded.keys === digestOf(requestAt(generation))
    return stands ? recorded : undefined
  }

  const record = (
    basis: MatchOutcomeDto['basis'],
    modes: Pick<MatchOutcomeDto, 'research' | 'images'>,
    covered: string,
    targetPartPk: string | null = null,
    chosen = false,
  ) => {
    const { searchGeneration, settledGeneration } = lot.row()
    // `recordOperatorChoice` decides for the search it asks for, before that settles.
    const generation = chosen ? searchGeneration : settledGeneration
    question = undefined
    recorded = {
      ...{ outcome: outcomeRecord(LOT, 1n, basis, modes), covered, targetPartPk, chosen },
      revision: lot.row().identityRevision,
      keys: digestOf(requestAt(generation)),
      binding: lot.row().binding,
    }
    lot.change({ state: STATES[basis.kind] })
  }

  const open = (kind: MatchQuestionKindDto) => {
    const { settledGeneration } = lot.row()
    const content = matchQuestion(kind, 'A resistor', found!)
    // `askedByAmendment`, which Decide again finds too.
    const amendment = requestAt(settledGeneration).reason === 'amendment_question'
    const { binding } = lot.row()
    question = { content, generation: settledGeneration, amendment, binding }
    lot.change({ state: 'question' })
  }

  /** `standingOf` */
  const standing = (): MatchStanding => {
    const row = lot.row()
    const now = outcome(row.searchGeneration)
    return {
      identity: decodeIdentity(row),
      captureTarget: lot.binding().part_pk,
      ...(now ? { outcome: now } : {}),
      ...(recorded ? { recorded } : {}),
      ...(question
        ? {
            openQuestion: {
              kind: question.content.kind,
              covered: questionCoveredOf(question.content),
              identity: requestAt(question.generation).identity,
              pinned: pinned(question.generation, row.searchGeneration),
              bindingHeld: !question.amendment || sameBinding(question.binding, row.binding),
              ...(question.amendment ? { amendment: 'current' as const } : {}),
            },
          }
        : {}),
    }
  }

  const resultOf = (keys: readonly MatchKeyDto[], finds: Finds): MatchResult => {
    const key = keys.find((item) => searchable([item]))
    const has_image = finds !== 'changed'
    const candidate =
      key && finds !== 'nothing'
        ? partCandidate({
            part: { pk: lot.partPk, name: 'RES-0144', has_image },
            matched_by: [{ key, reason: key.kind === 'sku' ? 'sku' : 'mpn_and_manufacturer' }],
            missing: [
              { kind: 'datasheet' },
              ...(has_image ? [] : [{ kind: 'part_image' as const }]),
            ],
          })
        : undefined
    return matchResult({
      generation: lot.row().searchGeneration.toString(),
      searched: key ? 'remote' : 'local_only',
      keys: [...keys],
      candidates: candidate ? [candidate] : [],
      verdict: candidate ? 'exact' : 'none',
    })
  }

  /** `answerRefusal`: whether an open question takes an answer now. */
  const asks = () => {
    const { state, settledGeneration } = lot.row()
    return (
      question !== undefined &&
      state === 'question' &&
      !pending() &&
      lot.current() &&
      pinned(question.generation, settledGeneration) &&
      (!question.amendment || sameBinding(question.binding, lot.binding())) &&
      bound()
    )
  }

  return {
    pending,
    bound,
    asks,
    asked: () => question !== undefined,
    /** Whether an amendment opened the question, which Check again then leaves (`checkMatches`). */
    asksOfAmendment: () => question?.amendment === true,
    /** Whether an outcome for what the lot is now is in force, on the Part it was made for. */
    stands: () => !pending() && bound() && outcome() !== undefined,
    /**
     * Whether an amendment is taken and applied (`refuseHeldLot`, `refuseChangedIdentity`,
     * `stillBuildsOn`): from a session the last outcome started, on the lot's Part now and an
     * identity it knows that is all current, unless the lot asks. A search may be pending.
     */
    amends: () =>
      !question &&
      recorded !== undefined &&
      recorded.outcome.research.mode !== 'skipped' &&
      sameBinding(recorded.binding, lot.binding()) &&
      bound() &&
      lot.current() &&
      known === lot.row().identityRevision &&
      (pending() || outcome() !== undefined),
    /** Research's own amendment was merged, and its session told the new revision. */
    amended: () => {
      known = lot.row().identityRevision
    },
    settle: (finds: Finds) => {
      if (!pending()) {
        return
      }
      const { searchGeneration } = lot.row()
      const result = resultOf(requestAt(searchGeneration).keys, finds)
      const step = nextStep(result, standing())
      found = result
      lot.change({ settledGeneration: searchGeneration })
      known = lot.row().identityRevision
      const covered = coveredOf(result)
      switch (step.kind) {
        case 'question':
          open(step.questionKind)
          break
        case 'identify':
          record({ kind: 'identify' }, IDENTIFY_MODES, covered)
          break
        case 'clear':
          record({ kind: 'clear' }, decisionModes('new_part', undefined), covered)
          break
        case 'keep':
          // `reconcileOutcomeStages`: Research goes on for the lot's Part now, or starts again.
          recorded = { ...recorded!, binding: lot.row().binding }
          lot.change({ state: STATES[recorded.outcome.basis.kind] })
          break
        default:
      }
    },
    /** The decision in force for the latest search request (`standingOutcome`). */
    standing: () => outcome(lot.row().searchGeneration),
    /** As `recordOperatorChoice` does, once its search is requested. */
    choose: () => {
      const covered = coveredOf({ candidates: [] })
      record({ kind: 'decision', decision: 'add_stock' }, CHOSEN_MODES, covered, lot.partPk, true)
    },
    /** `askWithoutSearch`, once its request is committed: an amendment's question. */
    askOfAmendment: (kind: 'conflict' | 'unresolved') => {
      const { searchGeneration } = lot.row()
      // `settleWithoutReads`, whatever the keys.
      const { keys } = requestAt(searchGeneration)
      const note = {
        stage: 'research' as const,
        kind: 'relation' as const,
        text: 'Read the marking.',
      }
      found = { ...resultOf(keys, 'nothing'), searched: 'local_only', notes: [note] }
      lot.change({ settledGeneration: searchGeneration })
      open(kind)
    },
    /** `reopenMatch`: Decide again, from the latest settled search. */
    decideAgain: () => {
      if (pending() || question || !found) {
        return
      }
      const basis = outcome()?.outcome.basis
      const onPart =
        basis?.kind === 'decision' && ['add_stock', 'fill_gaps'].includes(basis.decision)
      const lost = onPart ? 'target_lost' : 'unresolved'
      open(found.candidates.length ? 'candidates' : lost)
    },
    /** Whether the open question takes this decision now. */
    offers: (decision: 'new_part' | 'add_stock' | 'fill_gaps') =>
      asks() &&
      questionOptions(question!.content.kind, question!.content.candidates).some(
        ({ effect }) => effect.kind === 'decision' && effect.decision === decision,
      ),
    /** `settleAnswer`, once Capture has the lot on the decision's Part. */
    decide: (decision: 'new_part' | 'add_stock' | 'fill_gaps') => {
      const { candidates } = question!.content
      const covered = coveredOf({ candidates })
      const [only] = decision === 'new_part' ? [] : candidates
      const candidate = only?.kind === 'part' ? only : undefined
      record(
        { kind: 'decision', decision },
        decisionModes(decision, candidate),
        covered,
        candidate?.part.pk,
      )
    },
  }
}
