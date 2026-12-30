import { assert, describe, test } from 'vitest'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  processingJob,
  processingSnapshot,
  testId,
  TEST_IDS,
} from './testing/index.ts'
import { DEFAULT_DECISION_SETTINGS } from './agents.ts'
import type { CapturePartSpecDto } from './capture-catalogue.ts'
import type { ResearchV1Dto } from './processing.ts'
import type { MadeRecord } from './records-made.ts'
import {
  applyRecordChange,
  emptySettingsIntent,
  projectRecords,
  sha256Hex,
  validate,
  type CaptureSnapshotDto,
  type ProcessingJobDto,
  type RecordProposedValueDto,
} from './index.ts'

const context = TEST_IDS.targetContext
const part = testId('4', 1)
const lots = [TEST_IDS.lot, testId('5', 2)]
const note = {
  kind: 'note',
  note_id: TEST_IDS.note,
  text_sha256: sha256Hex(captureNote().text),
} as const
const category = {
  observation_id: testId('6', 1),
  target_context_id: context,
  model: 'category',
  pk: '81',
} as const
const stocked = {
  observation_id: testId('6', 2),
  target_context_id: context,
  model: 'part',
  pk: '144',
} as const

const spec = (tags: string[]): CapturePartSpecDto => ({
  name: '16 MHz crystal',
  category,
  parameters: [],
  manufacturer: null,
  supplier: null,
  tags,
})

type Choice = CaptureSnapshotDto['parts'][number]['choice']

function capture({
  auto = true,
  choice = { mode: 'create', spec: spec([]) },
}: { auto?: boolean; choice?: Choice } = {}) {
  const at = '2026-12-01T00:00:00.000Z'
  const observed = { target_context_id: context, observed_at: at }
  return captureSnapshot({
    revision: '9',
    parts: [{ id: part, label: 'Crystal', revision: '2', choice }],
    lots: lots.map((id) => captureLot({ id, revision: '2', part_subject_id: part })),
    observations: [
      {
        id: category.observation_id,
        model: 'category',
        pk: category.pk,
        label: 'Crystals',
        mapping: { kind: 'category' },
        ...observed,
      },
      { id: stocked.observation_id, model: 'part', pk: stocked.pk, label: 'RES-0144', ...observed },
    ],
    settings_intent: {
      value: { ...emptySettingsIntent(), shared_tags: { manual: [], auto } },
      default_location_draft: null,
      version: '1',
      actor_id: TEST_IDS.actor,
      created_at: at,
    },
  })
}

type Tag = NonNullable<ResearchV1Dto['tags']>[number]
type Proposal = ProcessingJobDto['proposals'][number]

const tag = (name: string, more: Partial<Tag> = {}): Tag => ({
  name,
  sources: [note],
  confidence: 'medium',
  ...more,
})

/** One lot's Research, with the server's check of each tag it suggested. */
function output(
  n: number,
  lot: string,
  values: Partial<ResearchV1Dto>,
  more: Partial<Proposal> = {},
) {
  return processingJob({
    id: testId('7', n),
    attempt_id: testId('8', n),
    subject_id: lot,
    state: 'ready',
    can_cancel: false,
    proposals: [
      {
        id: testId('9', n),
        message_id: testId('a', n),
        value: {
          schema_version: 'research/1',
          subject_id: lot,
          summary: 'A 16 MHz crystal.',
          sources: [note],
          relies_on: { fields: ['research'], sources: [note] },
          ...values,
        },
        currentness: { state: 'current' },
        ...(values.tags ? { tag_checks: values.tags.map(() => 'checked' as const) } : {}),
        ...more,
      },
    ],
  })
}

function records(batch: CaptureSnapshotDto, jobs: ProcessingJobDto[], made: MadeRecord[] = []) {
  const result = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: batch,
    processing: processingSnapshot(batch, { jobs }),
    lotGroups: null,
    stageEffects: true,
    madeRecords: made,
  })
  validate('BatchRecords', result)
  return result.records.find((record) => record.key === `part:${part}`)!
}

const suggestions = (values: RecordProposedValueDto[] = []) =>
  values.filter(({ field }) => field === 'tag')

describe('the tags Research suggests for a Part', () => {
  const crystalOscillator = output(
    1,
    lots[0]!,
    { tags: [tag('Timing'), tag('Through hole', { source_kind: 'label', reason: 'Its leads.' })] },
    { tag_checks: ['checked', 'name_exists'] },
  )

  test('each is an edit adding it to the tags the Part has, with what was found of it', () => {
    const batch = capture({ choice: { mode: 'create', spec: spec(['Bench']) } })
    const [first, second, ...rest] = suggestions(
      records(batch, [crystalOscillator]).proposed_values,
    )
    assert.isEmpty(rest)
    assert.deepInclude(first, {
      value: 'Timing',
      state: 'suggestion',
      step: 'research',
      confidence: 'medium',
      proposal_id: testId('9', 1),
      tag_check: 'checked',
    })
    assert.deepInclude(second, {
      value: 'Through hole',
      tag_check: 'name_exists',
      source_kind: 'label',
      stated_reason: 'Its leads.',
    })
    assert.deepEqual(first!.confirm, {
      kind: 'record',
      target: { kind: 'part', part_subject_id: part },
      operation: { op: 'set_tags', tags: ['Bench', 'Timing'], base: ['Bench'] },
    })

    // Added, it is no longer suggested, and the next adds to it.
    const edit = first!.confirm as Extract<typeof first.confirm, { kind: 'record' }>
    const added = applyRecordChange(batch, edit)
    const choice: Extract<Choice, { mode: 'create' }> = {
      mode: 'create',
      spec: added.specs.get(part)!,
    }
    assert.deepEqual(choice.spec.tags, ['Bench', 'Timing'])
    const now = suggestions(records(capture({ choice }), [crystalOscillator]).proposed_values)
    assert.deepEqual(
      now.map(({ value }) => value),
      ['Through hole'],
    )
  })

  test('a tag the Part has in another case is not suggested, and Confirm all leaves tags out', () => {
    const batch = capture({ choice: { mode: 'create', spec: spec(['TIMING', 'through HOLE']) } })
    const described = output(1, lots[0]!, {
      tags: [tag('Timing')],
      description: { text: 'Quartz crystal', sources: [note], confidence: 'high' },
    })
    assert.isEmpty(suggestions(records(batch, [crystalOscillator]).proposed_values))
    const { confirm_all: all } = records(capture(), [described])
    assert.deepNestedInclude(all, {
      'choice.spec.tags': [],
      'choice.spec.description': 'Quartz crystal',
    })
  })

  test('two Parts holding one tag in two spellings share its record', () => {
    const batch = capture({ choice: { mode: 'create', spec: spec(['10\u00b5F', 'Audio']) } })
    const other = testId('4', 2)
    const [first, second] = batch.lots
    const two = captureSnapshot({
      ...batch,
      parts: [
        ...batch.parts,
        {
          id: other,
          label: 'Other',
          revision: '2',
          choice: { mode: 'create', spec: spec(['audio', '10\u03bcF']) },
        },
      ],
      lots: [first!, { ...second!, part_subject_id: other }],
    })
    const result = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: two,
      processing: undefined,
      lotGroups: null,
    })
    validate('BatchRecords', result)
    assert.deepEqual(
      result.records
        .filter(({ type }) => type === 'tag')
        .map((record) => [record.label, record.part_ids, record.lot_ids]),
      [
        ['10\u00b5F', [part, other], lots],
        ['Audio', [part, other], lots],
      ],
    )
  })

  test('none is offered with Auto off, from a stale output, or for a Part InvenTree has', () => {
    assert.isEmpty(
      suggestions(records(capture({ auto: false }), [crystalOscillator]).proposed_values),
    )
    const stale = output(
      1,
      lots[0]!,
      { tags: [tag('Timing')] },
      { currentness: { state: 'stale', reason: 'source_superseded' } },
    )
    assert.isEmpty(suggestions(records(capture(), [stale]).proposed_values))
    const existing = capture({ choice: { mode: 'set', value: stocked } })
    assert.isEmpty(suggestions(records(existing, [crystalOscillator]).proposed_values))
  })

  test('none is offered for a Part a round made or may have, whose added tags keep their source', () => {
    const batch = capture({ choice: { mode: 'create', spec: spec(['Timing']) } })
    for (const outcome of ['made', 'gone', 'unknown'] as const) {
      const round = { round_number: '1', run_id: testId('b', 1), outcome }
      const read = records(
        batch,
        [crystalOscillator],
        [{ kind: 'part', subject_id: part, approved: spec(['Timing']), round }],
      )
      assert.isEmpty(suggestions(read.proposed_values), outcome)
      const { origin } = read.fields.find(({ name }) => name === 'tags')!
      assert.deepInclude(origin, { step: 'research' })
    }
    assert.lengthOf(suggestions(records(batch, [crystalOscillator]).proposed_values), 1)
  })

  test('lots of one Part give one list, whichever of them suggested any', () => {
    const other = output(2, lots[1]!, { tags: [tag('timing'), tag('Oscillator')] })
    const untagged = output(1, lots[0]!, {})
    const names = (jobs: ProcessingJobDto[]) =>
      suggestions(records(capture(), jobs).proposed_values).map(({ value }) => value)
    assert.deepEqual(names([crystalOscillator, other]), ['Timing', 'Through hole'])
    assert.deepEqual(names([untagged, other]), ['timing', 'Oscillator'])
  })

  test('a Part with no values yet, or as many tags as it can hold, says why none can be added', () => {
    const blocked = (choice: Choice) =>
      suggestions(records(capture({ choice }), [crystalOscillator]).proposed_values).map(
        ({ confirm, blocked: why }) => [confirm, why?.slice(0, 11)],
      )
    const full = Array.from({ length: 32 }, (_, n) => `Tag ${n}`)
    assert.deepEqual(blocked({ mode: 'create', spec: spec(full) }), [
      [null, 'A Part hold'],
      [null, 'A Part hold'],
    ])
    const unset = blocked({ mode: 'unset' })
    assert.lengthOf(unset, 2)
    assert.isTrue(unset.every(([confirm, why]) => confirm === null && Boolean(why)))
  })

  test('tags are credited to Research only when it suggested every one', () => {
    const origin = (tags: string[]) =>
      records(capture({ choice: { mode: 'create', spec: spec(tags) } }), [
        crystalOscillator,
      ]).fields.find(({ name }) => name === 'tags')?.origin
    assert.deepInclude(origin(['timing', 'Through hole']), {
      kind: 'step',
      step: 'research',
      proposal_id: testId('9', 1),
    })
    assert.deepEqual(origin(['Timing', 'Bench']), { kind: 'operator' })
  })

  test('an added tag keeps its source once its output is stale, a current one coming first', () => {
    const stale = { currentness: { state: 'stale', reason: 'source_superseded' } } as const
    const gone = output(1, lots[0]!, { tags: [tag('Timing')] }, stale)
    const read = (tags: string[], jobs: ProcessingJobDto[]) => {
      const record = records(capture({ choice: { mode: 'create', spec: spec(tags) } }), jobs)
      const origin = record.fields.find(({ name }) => name === 'tags')?.origin
      return {
        from: origin?.kind === 'step' ? origin.proposal_id : origin?.kind,
        offered: suggestions(record.proposed_values).map(({ value }) => value),
      }
    }
    assert.deepEqual(read(['Timing'], [gone]), { from: testId('9', 1), offered: [] })
    assert.deepEqual(read([], [gone]), { from: 'operator', offered: [] })

    const later = output(2, lots[1]!, { tags: [tag('Timing'), tag('Oscillator')] })
    assert.deepEqual(read(['Timing'], [gone, later]), {
      from: testId('9', 2),
      offered: ['Oscillator'],
    })
    const other = output(2, lots[1]!, { tags: [tag('Oscillator')] })
    assert.deepEqual(read(['Timing', 'Oscillator'], [gone, other]).from, testId('9', 1))

    // Another lot of the Part, whose tags come first, finished after this one's was added.
    assert.deepEqual(read(['Oscillator'], [crystalOscillator, other]), {
      from: testId('9', 2),
      offered: ['Timing', 'Through hole'],
    })
  })
})
