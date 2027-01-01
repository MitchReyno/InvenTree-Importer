import { describe, expect, it } from 'vitest'
import type {
  CaptureSnapshotDto,
  OperatorLotDto,
  OperatorReviewDto,
  ProcessingJobDto,
  ProcessingQuestionV2Dto,
  ProcessingSnapshotDto,
} from '@invimport/contracts'
import {
  approvedLotIds,
  canSelect,
  lastRounds,
  FILTER_LABELS,
  GROUP_LABELS,
  matchesFilter,
  closedBySession,
  openQuestionsByLot,
  parseReviewLocation,
  settleFromHash,
  settleHash,
  questionedLotIds,
  releasedLots,
  queueGroup,
  quantityProvenance,
  REVIEW_FILTERS,
} from './review-model'

const review = (lots: [string, boolean][]) =>
  ({
    lots: lots.map(([lot_id, approved]) => ({ lot_id, approved })),
  }) as unknown as OperatorReviewDto

describe('approvedLotIds', () => {
  it('keeps lots the last accepted review added while the current one is unread', () => {
    expect([
      ...approvedLotIds(
        undefined,
        review([
          ['a', true],
          ['b', false],
        ]),
      ),
    ]).toEqual(['a'])
  })

  it('takes a newer review alone, since a round may have released a lot', () => {
    expect([...approvedLotIds(review([['b', true]]), review([['a', true]]))]).toEqual(['b'])
  })
})

it('a lot’s last round has it, or never added it and let it go', () => {
  const round = (live: boolean) => ({ round_number: '2', run_id: null, outcome: 'waiting', live })

  const lots = [
    { lot_id: 'a', last_round: round(true) },
    { lot_id: 'b', last_round: round(false) },
    { lot_id: 'c' },
  ]
  const rounds = lastRounds({ lots } as unknown as OperatorReviewDto)
  expect([...rounds.keys()]).toEqual(['a', 'b'])
  expect(releasedLots({ lots } as unknown as OperatorReviewDto).size).toBe(0)
  const never = { ...round(false), outcome: 'not_made' }
  const review = { lots: [...lots, { lot_id: 'd', last_round: never }] }
  expect([...releasedLots(review as unknown as OperatorReviewDto).keys()]).toEqual(['d'])
  expect(lastRounds(undefined).size).toBe(0)
})

describe('the Needs answer filter', () => {
  const processing = {
    jobs: [
      {
        stage: 'examine',
        questions: [
          { id: 'q-a', state: 'open', subject_id: 'a' },
          { id: 'q-b', state: 'answered', subject_id: 'b' },
          { id: 'q-part', state: 'open', subject_id: 'p' },
          { id: 'q-none', state: 'open', subject_id: null },
        ],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  const batch = {
    lots: [
      { id: 'a', part_subject_id: null },
      { id: 'b', part_subject_id: null },
      { id: 'c', part_subject_id: 'p' },
      { id: 'd', part_subject_id: 'p' },
    ],
  } as unknown as CaptureSnapshotDto

  const lot = (lot_id: string) => ({ lot_id }) as OperatorLotDto

  it('shows lots with an open question of their own or on their Part', () => {
    const questions = openQuestionsByLot(processing, batch)

    expect([...questions.keys()]).toEqual(['a', 'c', 'd'])
    expect(questions.get('c')).toMatchObject({ id: 'q-part', step: 'examine' })
    expect(matchesFilter(lot('a'), 'needs_answer', questions)).toBe(true)
    expect(matchesFilter(lot('b'), 'needs_answer', questions)).toBe(false)
  })

  it('shows a lot with an asked field as needing an answer, beside the agents’ questions', () => {
    const ids = questionedLotIds(processing, batch, [{ lot_id: 'b' }, { lot_id: 'gone' }])

    expect([...ids].sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(matchesFilter(lot('b'), 'needs_answer', ids)).toBe(true)
    // Answering it is not one of the agents' questions, so the panel offers none.
    expect(openQuestionsByLot(processing, batch).has('b')).toBe(false)
    expect(questionedLotIds(processing, batch, []).has('b')).toBe(false)
  })

  it('offers a lot its oldest open question, whichever job asked it', () => {
    const asked = {
      jobs: [
        {
          stage: 'research',
          questions: [
            {
              id: 'q-new',
              state: 'open',
              subject_id: 'a',
              asked_at: '2026-11-08T05:00:00Z',
            },
          ],
        },
        {
          stage: 'examine',
          questions: [
            {
              id: 'q-old',
              state: 'open',
              subject_id: 'a',
              asked_at: '2026-11-08T04:00:00Z',
            },
          ],
        },
      ],
    } as unknown as ProcessingSnapshotDto
    expect(openQuestionsByLot(asked, batch).get('a')).toMatchObject({
      id: 'q-old',
      step: 'examine',
    })
  })

  it('offers a question that holds the lot’s approval before an older one that does not', () => {
    const asked = {
      jobs: [
        {
          stage: 'examine',
          questions: [
            { id: 'q-old', state: 'open', subject_id: 'a', asked_at: '2026-11-08T04:00:00Z' },
            {
              id: 'q-holds',
              state: 'open',
              subject_id: 'a',
              asked_at: '2026-11-08T05:00:00Z',
              blocks_approval: true,
            },
            {
              id: 'q-holds-later',
              state: 'open',
              subject_id: 'a',
              asked_at: '2026-11-08T06:00:00Z',
              blocks_approval: true,
            },
          ],
        },
      ],
    } as unknown as ProcessingSnapshotDto
    expect(openQuestionsByLot(asked, batch).get('a')).toMatchObject({ id: 'q-holds' })
  })

  it('shows nothing before Processing is read', () => {
    expect(matchesFilter(lot('a'), 'needs_answer')).toBe(false)
    expect(openQuestionsByLot(undefined, batch).size).toBe(0)
  })
})

it('lists what sessions closed about a lot or its Part, newest first', () => {
  const closed = (id: string, subject_id: string, day?: number) => ({
    id,
    subject_id,
    state: 'superseded',
    ...(day
      ? { closure: { reason: 'invalid', note: null, closed_at: `2026-12-0${day}T00:00:00.000Z` } }
      : {}),
  })

  const questions = [
    closed('older', 'a', 1),
    closed('newer', 'part', 2),
    closed('replaced', 'a'),
    closed('elsewhere', 'b', 3),
  ]
  const processing = { jobs: [{ questions }] } as unknown as ProcessingSnapshotDto

  const ids = (part_subject_id: string | null) =>
    closedBySession(processing, { id: 'a', part_subject_id }).map((question) => question.id)

  expect(ids('part')).toEqual(['newer', 'older'])
  expect(ids(null)).toEqual(['older'])
  expect(closedBySession(undefined, { id: 'a', part_subject_id: null })).toEqual([])
})

describe('excluded lots', () => {
  const excluded = {
    lot_id: 'x',
    review_state: 'needs_review',
    approved: false,
    issues: [{ code: 'lot_excluded', severity: 'blocking', message: 'Excluded: Bent leads.' }],
    excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
  } as unknown as OperatorLotDto

  it('match only All and Excluded, and sit in their own group', () => {
    const matching = REVIEW_FILTERS.filter((filter) => matchesFilter(excluded, filter))
    expect(matching).toEqual(['all', 'excluded'])
    expect(FILTER_LABELS.excluded).toBe('Excluded')
    expect(queueGroup(excluded)).toBe('excluded')
    expect(GROUP_LABELS.excluded).toBe('Excluded')
  })
})

describe('stepped questions in Review', () => {
  it('reach the affected lot, or every lot of a Part, through the shared subject', () => {
    const jobId = '00000000-0000-4000-8000-000000000001'
    const attemptId = '00000000-0000-4000-8000-000000000002'

    const stepped = (id: string, subject: string) =>
      ({
        id,
        job_id: jobId,
        attempt_id: attemptId,
        input_sha256: 'a'.repeat(64),
        revision: '1',
        state: 'open',
        subject_id: subject,
        schema_version: 'bench-intake-question/2',
        fields: ['identity'],
        reason: 'The date codes differ.',
        steps: [{ id: 'why', prompt: 'Why?', assumption: 'Same MPN.', answer: { kind: 'text' } }],
      }) satisfies ProcessingQuestionV2Dto

    const job = {
      id: jobId,
      subject_id: null,
      stage: 'research',
      revision: '1',
      state: 'waiting_for_user',
      attempt_id: attemptId,
      input_sha256: 'a'.repeat(64),
      attempt_number: '1',
      qualification: 'native_unverified',
      can_cancel: true,
      proposals: [],
      questions: [stepped('q-lot', 'a'), stepped('q-part', 'p')],
    } satisfies ProcessingJobDto
    const processing = {
      runner_status: 'native_unverified',
      archived: false,
      batch_id: '00000000-0000-4000-8000-000000000003',
      capture_revision: '4',
      jobs: [job],
      cursor: { stream_id: '00000000-0000-4000-8000-000000000004', sequence: '1' },
    } satisfies ProcessingSnapshotDto
    const batch = {
      lots: [
        { id: 'a', part_subject_id: null },
        { id: 'b', part_subject_id: 'p' },
        { id: 'c', part_subject_id: null },
      ],
    }
    const questions = openQuestionsByLot(processing, batch)
    expect(questions.get('a')?.id).toBe('q-lot')
    expect(questions.get('b')?.id).toBe('q-part')
    expect(questions.has('c')).toBe(false)
  })
})

describe('a link to what holds a lot', () => {
  it('opens the lot in Review and names what to settle there', () => {
    const hash = settleHash('batch', 'lot', 'problem')
    expect(parseReviewLocation(hash)).toEqual({ lotId: 'lot', view: 'evidence', filter: 'all' })
    expect(settleFromHash(hash)).toBe('problem')
    expect(settleFromHash(settleHash('batch', 'lot', 'question'))).toBe('question')
  })

  it('names nothing for any other link', () => {
    expect(settleFromHash('#batch/review/lots/lot?filter=blocking')).toBeNull()
    expect(settleFromHash('#batch/review/lots/lot?settle=else')).toBeNull()
  })
})

describe('where a lot’s quantity came from', () => {
  it.each([
    [{ mode: 'inherit' }, 'unset'],
    [{ mode: 'unset' }, 'unset'],
    [{ mode: 'set', value: '5' }, 'human'],
    [{ mode: 'clear' }, 'cleared'],
    [{ mode: 'unknown' }, 'unknown'],
  ] as const)('reads %o as %s', (quantity, provenance) => {
    expect(quantityProvenance(quantity)).toBe(provenance)
  })
})

describe('canSelect', () => {
  const lot = (...codes: string[]) => ({
    lots: [
      {
        lot_id: 'a',
        reviewed: false,
        issues: codes.map((code) => ({ code, message: '', lot_id: 'a', run_id: null })),
      },
    ],
  })

  it('takes a lot with problems to fix, or none', () => {
    expect(canSelect(lot(), 'a')).toBe(true)
    expect(canSelect(lot('quantity_required', 'lot_excluded'), 'a')).toBe(true)
  })

  it('refuses one approved, split or merged, or not in the workspace', () => {
    expect(canSelect(lot('original_contribution_already_approved'), 'a')).toBe(false)
    expect(canSelect(lot('batch_archived', 'lot_retired'), 'a')).toBe(false)
    expect(canSelect(lot(), 'b')).toBe(false)
  })
})
