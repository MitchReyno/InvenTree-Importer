import type {
  MatchDecisionDto,
  MatchIdentityDto,
  MatchOutcomeDto,
  MatchQuestionKindDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { CHOSEN_MODES } from '#/processing/match/choice.service.ts'
import { searchable } from '#/processing/match/keys.ts'
import {
  acceptedInactive,
  chosenImages,
  coveredOf,
  decisionModes,
  IDENTIFY_MODES,
  foundFor,
  nextStep,
  operatorsChoice,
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
import type { processingMatchOutcomes } from '#/processing/match/schema.ts'
import { LOT, matchResult, partCandidate } from './match-results.ts'

/** What InvenTree gives a search: nothing, its one Part, or that Part imageless or inactive. */
export type Finds = 'nothing' | 'part' | 'changed' | 'inactive'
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
    | (Outcome & {
        revision: bigint
        keys: string
        binding: MatchRow['binding']
        generation: bigint
      })
    | undefined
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
    knew = true,
  ) => {
    const { searchGeneration, settledGeneration, outcomeRevision } = lot.row()
    // `recordOperatorChoice` decides for the search it asks for, before that settles.
    const generation = chosen ? searchGeneration : settledGeneration
    question = undefined
    recorded = {
      ...{
        outcome: outcomeRecord(LOT, outcomeRevision + 1n, basis, modes),
        covered,
        targetPartPk,
        chosen: operatorsChoice({ covered, targetPartPk }),
        inactiveAccepted: knew,
      },
      revision: lot.row().identityRevision,
      keys: digestOf(requestAt(generation)),
      ...{ binding: lot.row().binding, generation },
    }
    lot.change({ state: STATES[basis.kind], outcomeRevision: outcomeRevision + 1n })
  }

  const open = (kind: MatchQuestionKindDto) => {
    const { settledGeneration, outcomeRevision } = lot.row()
    const content = matchQuestion(kind, 'A resistor', found!)
    // `askedByAmendment`, which Decide again finds too.
    const amendment = requestAt(settledGeneration).reason === 'amendment_question'
    const { binding } = lot.row()
    question = { content, generation: settledGeneration, amendment, binding }
    // Opening one advances the revision without an outcome.
    lot.change({ state: 'question', outcomeRevision: outcomeRevision + 1n })
  }

  /** `standingOf` */
  const standing = (): MatchStanding => {
    const row = lot.row()
    const now = outcome(row.searchGeneration)
    return {
      identity: decodeIdentity(row),
      captureTarget: lot.binding().part_pk,
      ...(now ? { outcome: now } : {}),
      withoutPhotos: row.binding.operator,
      ...(recorded
        ? {
            recorded: {
              ...recorded,
              decidedFor: requestAt(recorded.generation).identity.kind,
              pinned:
                recorded.revision === row.identityRevision &&
                recorded.keys === digestOf(requestAt(row.searchGeneration)),
            },
          }
        : {}),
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

  /** `matchSearch`: the operator's chosen Part is read first, and for their choice nothing else. */
  const resultOf = (
    { keys, reason, chosen_part_pk: pk }: MatchRequest,
    finds: Finds,
  ): MatchResult => {
    const key = keys.find((item) => searchable([item]))
    const has_image = finds !== 'changed'
    const chose = reason === 'operator_choice'
    const candidate =
      key && !chose && finds !== 'nothing'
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
      searched: key || chose ? 'remote' : 'local_only',
      keys: [...keys],
      candidates: candidate ? [candidate] : [],
      ...(candidate && finds === 'inactive' ? { inactive: [lot.partPk] } : {}),
      verdict: candidate ? 'exact' : 'none',
      // `partOnCapture`: found, or else read by itself.
      ...(pk || lot.binding().part_pk === lot.partPk
        ? {
            capture_part: {
              ...{ pk: lot.partPk, name: 'RES-0144', has_image },
              state: finds === 'inactive' ? ('inactive' as const) : ('active' as const),
            },
          }
        : {}),
    })
  }

  /** A kept choice is recorded again when its Part's detail changes what Images does. */
  const keepImages = (images: MatchOutcomeDto['images'] | undefined) => {
    if (images) {
      const { outcome: kept } = recorded!
      const outcomeRevision = lot.row().outcomeRevision + 1n
      const modes = { research: kept.research, images }
      recorded = { ...recorded!, outcome: outcomeRecord(LOT, outcomeRevision, kept.basis, modes) }
      lot.change({ outcomeRevision })
    }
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
      const read = resultOf(requestAt(searchGeneration), finds)
      const result = foundFor(read, lot.binding().part_pk ?? undefined)
      const stood = standing()
      const step = nextStep(result, stood)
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
          keepImages(chosenImages(stood, result))
          lot.change({ state: STATES[recorded.outcome.basis.kind] })
          break
        default:
      }
    },
    /** `selectCurrentOutcome`, as stored: none while a question is open. */
    outcomeRow: (): typeof processingMatchOutcomes.$inferSelect | undefined => {
      if (question || !recorded) {
        return undefined
      }
      const outcomeBytes = Buffer.from(canonicalRecord(recorded.outcome))
      return {
        ...{ lotId: LOT, revision: lot.row().outcomeRevision, generation: recorded.generation },
        ...{ outcomeBytes, outcomeDigest: sha256(outcomeBytes) },
        targetPartPk: recorded.targetPartPk,
        ...{ coveredBytes: Buffer.from(recorded.covered), questionId: null },
        identityRevision: recorded.revision,
        keysDigest: Buffer.from(recorded.keys, 'hex'),
        recordedAt: new Date(0),
      }
    },
    /** Whether the operator's last decision left the lot out, in force or not. */
    leftOut: () =>
      recorded?.outcome.basis.kind === 'decision' &&
      recorded.outcome.basis.decision === 'already_imported',
    /** Whether the operator took the last decision's Part as inactive. */
    tookInactive: () => recorded?.inactiveAccepted === true,
    /** The decision in force for the latest search request (`standingOutcome`). */
    standing: () => outcome(lot.row().searchGeneration),
    /** As `requestNow` carries a decision on, once its search is requested, with its question. */
    choose: () => {
      const covered = coveredOf({ candidates: [] })
      const knew = recorded!.inactiveAccepted
      const basis = { kind: 'decision', decision: 'add_stock' } as const
      record(basis, CHOSEN_MODES, covered, lot.partPk, true, knew)
    },
    /** `askWithoutSearch`, once its request is committed: an amendment's question. */
    askOfAmendment: (kind: 'conflict' | 'unresolved') => {
      const { searchGeneration } = lot.row()
      // `settleWithoutReads`, whatever the keys.
      const asked = requestAt(searchGeneration)
      const note = {
        stage: 'research' as const,
        kind: 'relation' as const,
        text: 'Read the marking.',
      }
      // It reads no Part, so it has none to offer.
      const read = foundFor(resultOf(asked, 'nothing'), undefined)
      found = { ...read, searched: 'local_only', notes: [note] }
      lot.change({ settledGeneration: searchGeneration })
      open(kind)
    },
    /** `reopenMatch`: Decide again, from the latest settled search. */
    decideAgain: () => {
      if (pending() || question || !found) {
        return
      }
      const basis = outcome()?.outcome.basis
      found = foundFor(found, lot.binding().part_pk ?? undefined)
      const onPart =
        basis?.kind === 'decision' && ['add_stock', 'fill_gaps'].includes(basis.decision)
      const lost = onPart || found.capture_part ? 'target_lost' : 'unresolved'
      open(found.candidates.length ? 'candidates' : lost)
    },
    /** Whether the open question takes this decision now. */
    offers: (decision: MatchDecisionDto) =>
      asks() &&
      questionOptions(question!.content.kind, question!.content).some(
        ({ effect }) => effect.kind === 'decision' && effect.decision === decision,
      ),
    /** `settleAnswer`, once Capture has the lot on the decision's Part. */
    decide: (decision: MatchDecisionDto) => {
      const asked = question!.content
      const { candidates, capture_part: own } = asked
      const covered = coveredOf({ candidates })
      const [only] = candidates
      const part = only?.kind === 'part' ? only : own && { part: own, missing: [] }
      const onPart = decision === 'add_stock' || decision === 'fill_gaps'
      const candidate = onPart ? part : undefined
      record(
        { kind: 'decision', decision },
        decisionModes(decision, candidate),
        covered,
        candidate?.part.pk,
        false,
        acceptedInactive(asked, candidate?.part.pk ?? null),
      )
    },
  }
}
