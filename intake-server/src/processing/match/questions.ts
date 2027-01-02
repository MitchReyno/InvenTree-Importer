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

/** The question's one step; its options name what each answer does. */
export const MATCH_STEP_ID = 'decision'
/** Choice steps offer at most six options, so at most two Part candidates get their own. */
const OPTION_PARTS = 2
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

function partName(candidate: MatchPartCandidateDto) {
  return candidate.part.ipn ? `${candidate.part.ipn} · ${candidate.part.name}` : candidate.part.name
}

const FILL_ENDING = ", and fill what's missing"

const labelName = ({ part }: MatchPartCandidateDto) => part.ipn ?? part.name

/**
 * Names the Part, and what follows it. Every label must read differently, so the Part's number
 * follows a name that is cut to fit, that another offered Part shares, or that ends as a label
 * itself may: with a number or the fill ending.
 */
function addStockLabel(
  candidate: MatchPartCandidateDto,
  offered: readonly MatchPartCandidateDto[],
  ending = '',
) {
  const start = 'Add stock to '
  const text = labelName(candidate)
  const name = [...text]
  const room = OPTION_LABEL_CHARACTERS - start.length - ending.length
  const shared = offered.filter((other) => labelName(other) === text).length > 1
  const endsLikeLabel = /\(Part \d+\)$/.test(text) || text.endsWith(FILL_ENDING)
  if (name.length <= room && !shared && !endsLikeLabel) {
    return `${start}${text}${ending}`
  }
  const number = ` (Part ${candidate.part.pk})`
  const whole = name.length + number.length <= room
  const shown = whole ? text : `${name.slice(0, room - number.length - 1).join('')}…`
  return `${start}${shown}${number}${ending}`
}

/** The options a candidates question offers, each with what it does. */
export function candidateOptions(candidates: readonly MatchCandidateDto[]) {
  const options: { id: string; label: string; detail?: string; effect: MatchOptionEffect }[] = []
  const offered = partCandidates(candidates).slice(0, OPTION_PARTS)
  offered.forEach((candidate, index) => {
    options.push({
      id: `add_stock_${index + 1}`,
      label: addStockLabel(candidate, offered),
      detail: 'No research · a stock photo',
      effect: { kind: 'decision', decision: 'add_stock', partPk: candidate.part.pk },
    })
    if (fillable(candidate)) {
      options.push({
        id: `fill_gaps_${index + 1}`,
        label: addStockLabel(candidate, offered, FILL_ENDING),
        detail: 'Research only what InvenTree lacks · a stock photo',
        effect: { kind: 'decision', decision: 'fill_gaps', partPk: candidate.part.pk },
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

/** The options of each question kind; only a candidates question offers add stock. */
export function questionOptions(
  kind: MatchQuestionKindDto,
  candidates: readonly MatchCandidateDto[],
) {
  if (kind === 'candidates') {
    return candidateOptions(candidates)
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
) {
  const parts = partCandidates(candidates)
  switch (kind) {
    case 'contribution':
      return 'This lot looks already imported'
    case 'unresolved':
      return `What is ${lotLabel}?`.slice(0, 120)
    case 'target_lost':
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

function reasonOf(
  kind: MatchQuestionKindDto,
  candidates: readonly MatchCandidateDto[],
  contribution: MatchContributionHitDto | undefined,
  searched: boolean,
) {
  if (kind === 'contribution') {
    return contribution?.readable
      ? 'An earlier import round already approved this lot, so it must not become new stock.'
      : 'This lot was already approved, in a round you cannot open, so it must not become new stock.'
  }
  if (kind === 'unresolved') {
    return 'Match had nothing it could search InvenTree with. Research and Images wait for your answer.'
  }
  if (kind === 'target_lost' && !searched) {
    // Kept while photos leave or come back, so it has to be true of a lot with and without them.
    return "Match has no identifiers to search InvenTree with for this lot, for example because its photos were moved away. So it can't tell whether the Part chosen for the lot is right, or what that Part is missing. If the lot has no photos, you can still add stock to that Part without filling anything in: take the lot off the Part in Capture and choose the Part again. Research and Images wait for your answer."
  }
  if (kind === 'target_lost') {
    return 'Match searched again and found no candidates, so the add stock decision no longer has its Part. Research and Images wait for your answer.'
  }
  if (kind === 'conflict') {
    return "Research's identification disagrees with what the lot was identified as, so its identity was not changed and Match searched nothing. Correct the lot in Capture if Research is right. Research and Images wait for your answer."
  }
  const lines = candidates.map((candidate) =>
    candidate.kind === 'part'
      ? [partName(candidate), missingText(candidate)].filter(Boolean).join(' — ')
      : `${candidate.lot_label} in ${candidate.batch_title}, not yet approved`,
  )
  return [
    'Match found these before any research or photos. Research and Images for this lot wait for your answer.',
    ...lines,
  ]
    .join('\n')
    .slice(0, 2048)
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
  },
): MatchQuestionContent {
  const options = questionOptions(kind, found.candidates)
  const searched = searchable(found.keys)
  return {
    kind,
    title: titleOf(kind, found.candidates, lotLabel, searched),
    reason: reasonOf(kind, found.candidates, found.contribution, searched),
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
    notes: found.notes,
    ...(found.contribution ? { contribution: found.contribution } : {}),
  }
}
