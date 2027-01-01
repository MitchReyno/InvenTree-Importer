import {
  validate,
  type MatchLotDto,
  type MatchOutcomeDto,
  type MatchPartCandidateDto,
  type MatchQuestionDto,
} from '@invimport/contracts'

const LOT = '20000000-0000-4000-8000-000000000002'
const PROPOSAL = '40000000-0000-4000-8000-000000000001'
const KEY = { kind: 'mpn', mpn: 'LM358N', manufacturer: 'Texas Instruments' } as const

/** An exact candidate Part, IC-1. */
export function matchPart(extra: Partial<MatchPartCandidateDto> = {}): MatchPartCandidateDto {
  const part: MatchPartCandidateDto = {
    kind: 'part',
    part: { pk: '144', name: 'LM358N', ipn: 'IC-1', has_image: true },
    verdict: 'exact',
    matched_by: [{ key: KEY, reason: 'mpn_and_manufacturer' }],
    missing: [],
    parameters_known: true,
    stock: [],
    ...extra,
  }
  validate('MatchCandidate', part)

  return part
}

/** A clear search's outcome, with both stages in full. */
export function matchOutcome(extra: Partial<MatchOutcomeDto> = {}): MatchOutcomeDto {
  const outcome = {
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: LOT,
    revision: '1',
    basis: { kind: 'clear' },
    research: { stage: 'research', mode: 'full' },
    images: { stage: 'images', mode: 'full' },
    ...extra,
  } as MatchOutcomeDto
  validate('MatchOutcome', outcome)

  return outcome
}

/** A lot whose search found nothing and holds nothing up. */
export function matchLot(extra: Partial<MatchLotDto> = {}): MatchLotDto {
  const lot: MatchLotDto = {
    lot_id: LOT,
    identity: { kind: 'examine', proposal_id: PROPOSAL },
    state: 'clear',
    generation: '2',
    settled_generation: '2',
    keys: [KEY],
    searchable: true,
    candidates: [],
    waits: [],
    ...extra,
  }
  validate('MatchLot', lot)

  return lot
}

/** An open question asking whether the lot is IC-1. */
export function matchQuestion(extra: Partial<MatchQuestionDto> = {}): MatchQuestionDto {
  const question: MatchQuestionDto = {
    id: '60000000-0000-4000-8000-000000000001',
    lot_id: LOT,
    revision: '2',
    state: 'open',
    kind: 'candidates',
    title: 'Is this IC-1?',
    reason: 'InvenTree has a Part like it.\nIC-1 LM358N',
    steps: [
      {
        id: 'decision',
        prompt: 'What should happen?',
        assumption: 'Research and Images wait.',
        answer: {
          kind: 'choice',
          options: [
            { id: 'add_stock_1', label: 'Add stock to IC-1' },
            { id: 'new_part', label: 'It’s a new Part' },
          ],
          other: true,
        },
      },
    ],
    keys: [KEY],
    candidates: [matchPart()],
    notes: [],
    asked_at: '2026-11-24T02:00:00.000Z',
    ...extra,
  }
  validate('MatchQuestion', question)

  return question
}
