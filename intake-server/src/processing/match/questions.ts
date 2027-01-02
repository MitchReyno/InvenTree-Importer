import type {
  MatchCandidateDto,
  MatchContributionHitDto,
  MatchDecisionDto,
  MatchKeyDto,
  MatchPartCandidateDto,
  MatchQuestionKindDto,
  MatchQuestionNoteDto,
  QuestionStepDto,
} from '@invimport/contracts'

import { searchable } from './keys.ts'
import {
  offeredParts,
  partInactive,
  partInCapture,
  type CapturePart,
  type LeftOutChange,
} from './outcome.ts'

/** The question's one step; its options name what each answer does. */
export const MATCH_STEP_ID = 'decision'
/** The most options a choice step offers. */
const MAX_OPTIONS = 6
/** The options every candidates question has: a new Part and already imported. */
const OTHER_OPTIONS = 2
/** Adds stock to the Part the lot is on in Capture, which no search found. */
const OWN_PART_OPTION = 'add_stock_own'
/** The longest option label a choice step may carry. */
const OPTION_LABEL_CHARACTERS = 80

/** The content a match question carries, before it is stored with its pins. */
export interface MatchQuestionContent {
  kind: MatchQuestionKindDto
  title: string
  reason: string
  steps: QuestionStepDto[]
  keys: MatchKeyDto[]
  candidates: MatchCandidateDto[]
  /** The candidates InvenTree marked as inactive. The app's own record, as `capture_part` is. */
  inactive?: string[]
  /** The Part the lot was on in Capture. The app's own record: the API gives the question's words. */
  capture_part?: CapturePart
  notes: MatchQuestionNoteDto[]
  contribution?: MatchContributionHitDto
}

/** What an option does: a decision on a Part, or a choice that records none. */
export type MatchOptionEffect =
  { kind: 'decision'; decision: MatchDecisionDto; partPk?: string } | { kind: 'held' }

const FILLABLE = new Set(['datasheet', 'parameter', 'part_image'])

/** Whether InvenTree lacks something fill what's missing can fill on this Part. */
export function fillable(candidate: MatchPartCandidateDto) {
  return candidate.missing.some((missing) => FILLABLE.has(missing.kind))
}

function partCandidates(candidates: readonly MatchCandidateDto[]) {
  return candidates.filter(
    (candidate): candidate is MatchPartCandidateDto => candidate.kind === 'part',
  )
}

/** A short line naming what InvenTree lacks for the Part, or that it lacks nothing listed. */
function missingText(candidate: MatchPartCandidateDto) {
  const parameters = candidate.missing.filter((missing) => missing.kind === 'parameter').length
  const named = candidate.missing.flatMap((missing) => {
    switch (missing.kind) {
      case 'datasheet':
        return ['a datasheet']
      case 'part_image':
        return ['a Part image']
      case 'manufacturer_part':
        return ['a manufacturer Part']
      case 'supplier_part':
        return ['a supplier Part for this supplier']
      case 'parameter':
        return []
    }
  })
  if (parameters) {
    named.push(parameters === 1 ? '1 key parameter' : `${parameters} key parameters`)
  }
  const lacks = named.length ? [`InvenTree is missing ${named.join(', ')}.`] : []
  const unlisted =
    candidate.company_parts_apply === false
      ? [
          "InvenTree doesn't mark it purchaseable, so its manufacturer and supplier Parts weren't checked.",
        ]
      : []
  return [...lacks, ...unlisted].join(' ')
}

function partName({ ipn, name }: { ipn?: string; name: string }) {
  return ipn ? `${ipn} · ${name}` : name
}

type LabelledPart = Pick<CapturePart, 'pk' | 'name' | 'ipn'>

const FILL_ENDING = ", and fill what's missing"

const labelName = ({ ipn, name }: LabelledPart) => ipn ?? name

/**
 * Names the Part, and what follows it. Every label must read differently, so the Part's number
 * follows a name that is cut to fit, that another offered Part shares, or that ends as a label
 * itself may: with a number or the fill ending.
 */
function addStockLabel(part: LabelledPart, offered: readonly LabelledPart[], ending = '') {
  const start = 'Add stock to '
  const text = labelName(part)
  const name = [...text]
  const room = OPTION_LABEL_CHARACTERS - start.length - ending.length
  const shared = offered.filter((other) => labelName(other) === text).length > 1
  const endsLikeLabel = /\(Part \d+\)$/.test(text) || text.endsWith(FILL_ENDING)
  if (name.length <= room && !shared && !endsLikeLabel) {
    return `${start}${text}${ending}`
  }
  const number = ` (Part ${part.pk})`
  const whole = name.length + number.length <= room
  const shown = whole ? text : `${name.slice(0, room - number.length - 1).join('')}…`
  return `${start}${shown}${number}${ending}`
}

interface MatchOption {
  id: string
  label: string
  detail?: string
  effect: MatchOptionEffect
}

type Found = Pick<MatchQuestionContent, 'candidates' | 'capture_part' | 'inactive'>

/** What an option on this Part does, after that it is inactive when it is. */
const optionDetail = (found: Found, partPk: string, does: string) =>
  partInactive(found, partPk) ? `Inactive in InvenTree · ${does}` : does

/** Adds stock to the lot's Part in Capture, when nothing found offers it and InvenTree has it. */
function ownPartOptions(found: Found, offered: readonly LabelledPart[] = []): MatchOption[] {
  const own = partInCapture(found)
  if (!own || own.state === 'gone') {
    return []
  }
  return [
    {
      id: OWN_PART_OPTION,
      label: addStockLabel(own, [own, ...offered]),
      detail: optionDetail(found, own.pk, 'The Part it is on in Capture · a stock photo'),
      effect: { kind: 'decision', decision: 'add_stock', partPk: own.pk },
    },
  ]
}

/** The options a candidates question offers, each with what it does. */
export function candidateOptions(found: Found) {
  const candidates = offeredParts(found.candidates)
  const parts = candidates.map(({ part }) => part)
  const options = ownPartOptions(found, parts)
  const named = [...(options.length ? [found.capture_part!] : []), ...parts]
  candidates.forEach((candidate, index) => {
    const { pk } = candidate.part
    // Its own id keeps an inactive Part out of a batch answer, which wouldn't say that it is.
    const id = partInactive(found, pk) ? 'add_stock_inactive' : 'add_stock'
    options.push({
      id: `${id}_${index + 1}`,
      label: addStockLabel(candidate.part, named),
      detail: optionDetail(found, pk, 'No research · a stock photo'),
      effect: { kind: 'decision', decision: 'add_stock', partPk: pk },
    })
    // With the lot's own Part offered too, there may be no room left to fill the second one.
    const room = MAX_OPTIONS - OTHER_OPTIONS - (candidates.length - 1 - index)
    if (fillable(candidate) && options.length < room) {
      options.push({
        id: `fill_gaps_${index + 1}`,
        label: addStockLabel(candidate.part, named, FILL_ENDING),
        detail: optionDetail(found, pk, 'Research only what InvenTree lacks · a stock photo'),
        effect: { kind: 'decision', decision: 'fill_gaps', partPk: pk },
      })
    }
  })
  options.push(
    {
      id: 'new_part',
      label: "It's a new Part",
      detail: 'Full research and photos',
      effect: { kind: 'decision', decision: 'new_part' },
    },
    {
      id: 'already_imported',
      label: 'Already imported',
      detail: 'Leave this lot out',
      effect: { kind: 'decision', decision: 'already_imported' },
    },
  )
  return options
}

/**
 * The options of each question kind. One about candidates offers add stock to them, and it or one
 * about a lost Part offers it to the lot's Part in Capture.
 */
export function questionOptions(kind: MatchQuestionKindDto, found: Found): MatchOption[] {
  if (kind === 'candidates') {
    return candidateOptions(found)
  }
  if (kind === 'contribution') {
    return [
      {
        id: 'already_imported',
        label: 'Already imported',
        detail: 'Leave this lot out',
        effect: { kind: 'decision', decision: 'already_imported' } as MatchOptionEffect,
      },
      {
        id: 'keep_held',
        label: 'Keep it held for now',
        detail: 'Nothing runs while you look at the earlier import',
        effect: { kind: 'held' } as MatchOptionEffect,
      },
    ]
  }
  return [
    ...(kind === 'target_lost' ? ownPartOptions(found) : []),
    {
      id: 'new_part',
      label: "It's a new Part",
      detail: 'Full research and photos on what is known',
      effect: { kind: 'decision', decision: 'new_part' } as MatchOptionEffect,
    },
    {
      id: 'already_imported',
      label: 'Already imported',
      detail: 'Leave this lot out',
      effect: { kind: 'decision', decision: 'already_imported' } as MatchOptionEffect,
    },
  ]
}

function titleOf(
  kind: MatchQuestionKindDto,
  candidates: readonly MatchCandidateDto[],
  lotLabel: string,
  searched: boolean,
  own: CapturePart | undefined,
) {
  const parts = partCandidates(candidates)
  switch (kind) {
    case 'contribution':
      return 'This lot looks already imported'
    case 'unresolved':
      return `What is ${lotLabel}?`.slice(0, 120)
    case 'target_lost':
      if (own) {
        return own.state === 'gone'
          ? 'The Part this lot is on can no longer be used'
          : `Add this lot to ${own.ipn ?? own.name}?`.slice(0, 120)
      }
      return searched
        ? 'The Part this lot was going to add stock to no longer matches'
        : 'Match can no longer check the Part this lot is for'
    case 'conflict':
      return `Research says ${lotLabel} is a different part`.slice(0, 120)
    case 'candidates':
      if (parts.length === 1) {
        const verb = parts[0].verdict === 'exact' ? 'looks like' : 'may be'
        return `This ${verb} existing Part ${parts[0].part.ipn ?? parts[0].part.name}`.slice(0, 120)
      }
      if (parts.length > 1) {
        return `This may be one of ${parts.length} existing Parts`
      }
      return 'Another batch has a lot like this one'
  }
}

/** What is said first of a lot the operator left out, by what has changed since. */
const LEFT_OUT: Record<LeftOutChange, string> = {
  round_over:
    'You left this lot out as already imported, but the import round that had it is over and never added it.',
  photos_left:
    'You left this lot out as already imported, but the photos that answer was for have since moved away.',
  identity_changed:
    'You left this lot out as already imported, but what identifies it has changed since.',
  found_changed:
    'You left this lot out as already imported, but what Match finds for it has changed since.',
  reopened: 'You last left this lot out as already imported.',
}

// TODO(#1997): Decide again says this also of a lot whose search found nothing.
const NOTHING_TO_SEARCH =
  'Match has no identifiers to search InvenTree with for this lot, for example because its photos were moved away or show no part number.'

/**
 * Why the lot's Part in Capture is asked about. A question stays open while photos leave or come
 * back, so the words have to be true of a lot with and without them.
 */
function ownPartText(own: CapturePart, searched: boolean, found = false) {
  const on = `This lot is on ${partName(own)} in Capture`
  if (own.state === 'gone') {
    return `${on}, which is no longer in InvenTree.`
  }
  const inactive = own.state === 'inactive' ? ' InvenTree marks that Part as inactive.' : ''
  if (found) {
    return `${on}, which is one of the Parts Match found.${inactive}`
  }
  return searched
    ? `${on}, but what Match now knows about the lot didn't find that Part. Check that it is the right one before you add stock to it.${inactive}`
    : `${on}. ${NOTHING_TO_SEARCH} So it can't check that the Part is the right one.${inactive}`
}

function reasonOf(
  kind: MatchQuestionKindDto,
  {
    candidates,
    contribution,
    inactive,
    capture_part,
  }: Found & Pick<MatchQuestionContent, 'contribution'>,
  searched: boolean,
) {
  const own = partInCapture({ candidates, capture_part })
  if (kind === 'contribution') {
    return contribution?.readable
      ? 'An earlier import round already approved this lot, so it must not become new stock.'
      : 'This lot was already approved, in a round you cannot open, so it must not become new stock.'
  }
  if (kind === 'unresolved') {
    return 'Match had nothing it could search InvenTree with. Research and Images wait for your answer.'
  }
  if (kind === 'target_lost' && own) {
    return `${ownPartText(own, searched)} Research and Images wait for your answer.`.slice(0, 2048)
  }
  if (kind === 'target_lost' && !searched) {
    return `${NOTHING_TO_SEARCH} Research and Images wait for your answer.`
  }
  if (kind === 'target_lost') {
    return 'Match searched again and found no candidates, so the add stock decision no longer has its Part. Research and Images wait for your answer.'
  }
  if (kind === 'conflict') {
    return "Research's identification disagrees with what the lot was identified as, so its identity was not changed and Match searched nothing. Correct the lot in Capture if Research is right. Research and Images wait for your answer."
  }
  const lines = candidates.map((candidate) =>
    candidate.kind === 'part'
      ? [
          partName(candidate.part),
          [
            ...(inactive?.includes(candidate.part.pk) ? ['InvenTree marks it as inactive.'] : []),
            missingText(candidate),
          ]
            .filter(Boolean)
            .join(' '),
        ]
          .filter(Boolean)
          .join(' — ')
      : `${candidate.lot_label} in ${candidate.batch_title}, not yet approved`,
  )
  // One an option already offers needs saying only when it is inactive.
  const named = own ?? (capture_part?.state === 'inactive' ? capture_part : undefined)
  const found = partCandidates(candidates).some(({ part }) => part.pk === named?.pk)
  // The page shows the first line alone, and lists the candidates itself.
  const first = [
    ...(named ? [ownPartText(named, searched, found)] : []),
    'Match found these before any research or photos. Research and Images for this lot wait for your answer.',
  ]
  return [first.join(' '), ...lines].join('\n').slice(0, 2048)
}

/** The question for one lot, from what the search found. */
export function matchQuestion(
  kind: MatchQuestionKindDto,
  lotLabel: string,
  found: {
    keys: MatchKeyDto[]
    candidates: MatchCandidateDto[]
    notes: MatchQuestionNoteDto[]
    contribution?: MatchContributionHitDto
    capture_part?: CapturePart
    inactive?: string[]
  },
  /** Set for a lot the operator had left out: what changed since. */
  leftOut?: LeftOutChange,
): MatchQuestionContent {
  const options = questionOptions(kind, found)
  const searched = searchable(found.keys)
  const own = partInCapture(found)
  const unfound = searched ? 'Match found nothing in InvenTree for it.' : NOTHING_TO_SEARCH
  const reason =
    leftOut && kind === 'unresolved'
      ? `${unfound} Research and Images wait for your answer.`
      : reasonOf(kind, found, searched)
  return {
    kind,
    title:
      leftOut === 'round_over' && kind === 'unresolved'
        ? `${lotLabel} was never added`.slice(0, 120)
        : titleOf(kind, found.candidates, lotLabel, searched, own),
    reason: (leftOut ? `${LEFT_OUT[leftOut]} ${reason}` : reason).slice(0, 2048),
    steps: [
      {
        id: MATCH_STEP_ID,
        prompt: 'What should happen?',
        assumption: 'Research and Images for this lot wait for your answer.',
        answer: {
          kind: 'choice',
          options: options.map(({ id, label, detail }) => ({
            id,
            label,
            ...(detail ? { detail } : {}),
          })),
          other: kind !== 'contribution',
        },
      },
    ],
    keys: found.keys,
    candidates: found.candidates,
    ...(found.inactive ? { inactive: found.inactive } : {}),
    ...(found.capture_part ? { capture_part: found.capture_part } : {}),
    notes: found.notes,
    ...(found.contribution ? { contribution: found.contribution } : {}),
  }
}
