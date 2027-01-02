import { assert, expect, test } from 'vitest'
import {
  questionView,
  schemas,
  validate,
  validationIssues,
  type ProcessingAnswerV2Dto,
  type ProcessingQuestionDto,
} from './index.ts'
import { IntakeRequestError, processingClient } from '../generated/client.ts'

const id = (n: number) => `7c3e1d04-92ab-4f6e-b81d-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const choiceStep = {
  id: 'variant',
  prompt: 'Which part is it?',
  assumption: 'Working on ATmega328P-AU.',
  answer: {
    kind: 'choice',
    options: [
      { id: 'p', label: 'ATmega328P-AU' },
      { id: 'pb', label: 'ATmega328PB-AU', detail: 'The PB has a second UART.' },
    ],
    other: true,
  },
}
const numberStep = {
  id: 'left',
  prompt: 'How many are left?',
  assumption: 'Estimated 380.',
  answer: { kind: 'number' },
}
const textStep = {
  id: 'where',
  prompt: 'Where does it go?',
  assumption: 'Drawer R4.',
  answer: { kind: 'text' },
}
const ask = {
  schema_version: 'bench-intake-question/2',
  subject_id: id(1),
  reason: 'The packets differ in date code.',
  fields: ['identity', 'quantity'],
  title: 'Same Part, count and place',
  steps: [choiceStep, numberStep, textStep],
}

function issuePaths(name: keyof typeof schemas, value: unknown) {
  return validationIssues(name, value).map((issue) => issue.path)
}

test('a /2 ask holds 1 to 4 steps, each with a prompt, an assumption and an answer kind', () => {
  validate('SessionAskArgsV2', ask)
  validate('SessionAskArgsV2', { ...ask, title: undefined, steps: [choiceStep] })
  const { title: _title, ...untitled } = ask
  validate('SessionAskArgsV2', untitled)
  validate('SessionAskArgsV2', { ...ask, subject_id: null })
  validate('SessionAskArgsV2', { ...ask, steps: [choiceStep, numberStep, textStep, textStep] })
  assert.ok(
    issuePaths('SessionAskArgsV2', { ...ask, steps: [...ask.steps, textStep, textStep] }).some(
      (path) => path.startsWith('/steps'),
    ),
  )
  assert.ok(issuePaths('SessionAskArgsV2', { ...ask, steps: [] }).includes('/steps'))
  const { assumption: _assumption, ...noAssumption } = textStep
  assert.ok(
    issuePaths('SessionAskArgsV2', { ...ask, steps: [noAssumption] }).includes(
      '/steps/0/assumption',
    ),
  )
  // Blank text shows the operator nothing, so it is refused like missing text.
  assert.ok(issuePaths('SessionAskArgsV2', { ...ask, title: '\t' }).includes('/title'))
  // Invisible characters alone show nothing either: a zero-width space, a BOM, a lone combining mark.
  for (const invisible of [' \n ', '\u200b', '\ufeff\u00a0', '\u0301']) {
    for (const field of ['prompt', 'assumption']) {
      const blank = { ...textStep, [field]: invisible }
      assert.ok(
        issuePaths('SessionAskArgsV2', { ...ask, steps: [blank] }).includes(`/steps/0/${field}`),
        `${field} ${JSON.stringify(invisible)}`,
      )
    }
  }
  validate('SessionAskArgsV2', { ...ask, steps: [{ ...textStep, assumption: '\u200bTen.' }] })
  assert.throws(() => validate('SessionAskArgsV2', { ...ask, fields: [] }))
  assert.throws(() => validate('SessionAskArgsV2', { ...ask, fields: ['quantity', 'quantity'] }))
  assert.throws(() => validate('SessionAskArgsV2', { ...ask, fields: ['approval'] }))
  const { fields: _fields, ...noFields } = ask
  assert.throws(() => validate('SessionAskArgsV2', noFields))
  // An ask of one prompt and no steps is refused, with issues showing the stepped shape.
  assert.ok(
    validationIssues('SessionAskArgsV2', {
      kind: 'quantity',
      subject_id: id(1),
      prompt: 'How many?',
      reason: 'Torn label.',
      fields: ['quantity'],
      assumption: 'Ten.',
    }).length,
  )
})

test('a /2 ask bounds options, labels, details, prompts and the title', () => {
  const withOptions = (options: unknown[]) => ({
    ...ask,
    steps: [{ ...choiceStep, answer: { ...choiceStep.answer, options } }],
  })
  const option = (n: number) => ({ id: `o${n}`, label: `Option ${n}` })
  validate('SessionAskArgsV2', withOptions([1, 2, 3, 4, 5, 6].map(option)))
  assert.ok(
    issuePaths('SessionAskArgsV2', withOptions([option(1)])).includes('/steps/0/answer/options'),
  )
  assert.ok(
    issuePaths('SessionAskArgsV2', withOptions([1, 2, 3, 4, 5, 6, 7].map(option))).includes(
      '/steps/0/answer/options',
    ),
  )
  validate('SessionAskArgsV2', withOptions([option(1), { id: 'x', label: 'x'.repeat(80) }]))
  assert.ok(
    issuePaths(
      'SessionAskArgsV2',
      withOptions([option(1), { id: 'x', label: 'x'.repeat(81) }]),
    ).includes('/steps/0/answer/options/1/label'),
  )
  assert.ok(
    issuePaths('SessionAskArgsV2', withOptions([option(1), { id: 'x', label: '\u200b' }])).includes(
      '/steps/0/answer/options/1/label',
    ),
  )
  validate(
    'SessionAskArgsV2',
    withOptions([option(1), { id: 'x', label: 'x', detail: 'd'.repeat(160) }]),
  )
  assert.throws(() =>
    validate(
      'SessionAskArgsV2',
      withOptions([option(1), { id: 'x', label: 'x', detail: 'd'.repeat(161) }]),
    ),
  )
  assert.throws(() =>
    validate('SessionAskArgsV2', withOptions([option(1), { id: 'Bad ID', label: 'x' }])),
  )
  validate('SessionAskArgsV2', { ...ask, steps: [{ ...textStep, prompt: 'p'.repeat(500) }] })
  assert.ok(
    issuePaths('SessionAskArgsV2', {
      ...ask,
      steps: [{ ...textStep, prompt: 'p'.repeat(501) }],
    }).includes('/steps/0/prompt'),
  )
  validate('SessionAskArgsV2', { ...ask, title: 't'.repeat(120) })
  assert.throws(() => validate('SessionAskArgsV2', { ...ask, title: 't'.repeat(121) }))
  assert.throws(() =>
    validate('SessionAskArgsV2', {
      ...ask,
      steps: [{ ...choiceStep, answer: { kind: 'choice', options: choiceStep.answer.options } }],
    }),
  )
})

const answerBase = {
  schema_version: 'bench-intake-answer/2',
  expected_question_revision: '1',
  expected_capture_revision: '3',
  attempt_id: id(2),
  input_sha256: digest('a'),
}

test('an answer gives one value per step', () => {
  validate('ProcessingAnswer', {
    ...answerBase,
    steps: [
      { step_id: 'variant', value: { kind: 'choice', option_id: 'pb' } },
      { step_id: 'left', value: { kind: 'number', value: '380', basis: 'estimated' } },
      { step_id: 'where', value: { kind: 'text', text: 'Drawer R4' } },
    ],
  })
  validate('ProcessingAnswer', {
    ...answerBase,
    steps: [
      { step_id: 'variant', value: { kind: 'choice', other: 'A clone' } },
      { step_id: 'left', value: { kind: 'text', text: 'Still sealed in the reel' } },
    ],
  })
  const refused = [
    { ...answerBase, steps: Array(5).fill({ step_id: 'a', value: { kind: 'text', text: 'x' } }) },
    {
      ...answerBase,
      steps: [{ step_id: 'a', value: { kind: 'number', value: 'about 380', basis: 'counted' } }],
    },
    {
      ...answerBase,
      steps: [{ step_id: 'a', value: { kind: 'choice', option_id: 'p', other: 'x' } }],
    },
    { ...answerBase, steps: [{ step_id: 'a', value: { kind: 'text', text: 'x'.repeat(2049) } }] },
    { ...answerBase, value: { kind: 'quantity', value: '10', basis: 'counted' } },
  ]
  for (const value of refused) {
    assert.throws(() => validate('ProcessingAnswer', value))
  }
})

const sessionBinding = {
  schema_version: 'bench-intake-session/1',
  job_id: id(3),
  attempt_id: id(2),
  command_id: id(4),
  input_sha256: digest('b'),
  sequence: '2',
}

test('the session envelope holds a stepped question and the inbox a stepped answer', () => {
  validate('SessionEnvelope', { ...sessionBinding, kind: 'question', payload: ask })
  const inboxBase = { id: id(5), seq: '1', created_at: '2026-11-23T01:02:03.004Z', kind: 'answer' }
  // An answer of one value and no steps is refused.
  assert.throws(() =>
    validate('SessionInboxItem', {
      ...inboxBase,
      payload: {
        question_id: id(6),
        answer_id: id(7),
        value: { kind: 'clarification', text: 'Same part.' },
      },
    }),
  )
  validate('SessionInboxItem', {
    ...inboxBase,
    payload: {
      question_id: id(6),
      answer_id: id(7),
      steps: [
        { step_id: 'variant', value: { kind: 'choice', option_id: 'pb', label: 'ATmega328PB-AU' } },
        { step_id: 'left', value: { kind: 'number', value: '380', basis: 'estimated' } },
        { step_id: 'where', value: { kind: 'text', text: 'Drawer R4' } },
      ],
    },
  })
  // A delivered option carries its label.
  assert.throws(() =>
    validate('SessionInboxItem', {
      ...inboxBase,
      payload: {
        question_id: id(6),
        answer_id: id(7),
        steps: [{ step_id: 'variant', value: { kind: 'choice', option_id: 'pb' } }],
      },
    }),
  )
})

const questionBase = {
  id: id(8),
  job_id: id(3),
  attempt_id: id(2),
  input_sha256: digest('a'),
  revision: '1',
  state: 'open',
  subject_id: id(1),
}

test('the read model sends each question once, and questionView gives the view every reader shows', () => {
  const stepped = {
    ...questionBase,
    schema_version: 'bench-intake-question/2',
    fields: ask.fields,
    title: ask.title,
    reason: ask.reason,
    steps: ask.steps,
  }
  validate('ProcessingQuestion', stepped)
  assert.throws(() =>
    validate('ProcessingQuestion', {
      ...stepped,
      spec: { kind: 'quantity', prompt: 'How many?', reason: 'Torn label.' },
    }),
  )
  // A question of one prompt and no steps is refused.
  assert.throws(() =>
    validate('ProcessingQuestion', {
      ...questionBase,
      spec: { kind: 'quantity', prompt: 'How many?', reason: 'Torn label.' },
      fields: ['quantity'],
      assumption: 'Ten.',
    }),
  )

  const view = questionView(stepped as ProcessingQuestionDto)
  assert.strictEqual(view.reason, 'The packets differ in date code.')
  assert.strictEqual(view.title, 'Same Part, count and place')
  assert.deepEqual(
    view.steps.map((step) => [step.id, step.answer.kind, step.assumption]),
    [
      ['variant', 'choice', 'Working on ATmega328P-AU.'],
      ['left', 'number', 'Estimated 380.'],
      ['where', 'text', 'Drawer R4.'],
    ],
  )
  const { title: _title, ...untitled } = stepped
  assert.strictEqual(questionView(untitled as ProcessingQuestionDto).title, 'Which part is it?')
  // A one-step question is labelled by its prompt, even with a title.
  assert.strictEqual(
    questionView({ ...stepped, steps: [textStep] } as ProcessingQuestionDto).title,
    'Where does it go?',
  )
  // An empty answer still validates, so the stored question can name the missing step.
  validate('ProcessingAnswer', { ...answerBase, steps: [] })
})

test('an invalid answer may name its step, and the client keeps it on the error', async () => {
  const body = {
    code: 'invalid_answer',
    message: 'Processing request could not be accepted.',
    recovery: 'none',
    correlation_id: 'c',
    step_id: 'left',
  }
  validate('ErrorDto', body)
  assert.throws(() => validate('ErrorDto', { ...body, step_id: 'Not a step' }))
  const client = processingClient('http://127.0.0.1:4310', '', async () =>
    Response.json(body, { status: 422 }),
  )
  const input: ProcessingAnswerV2Dto = {
    ...answerBase,
    schema_version: 'bench-intake-answer/2',
    steps: [{ step_id: 'left', value: { kind: 'number', value: '380', basis: 'counted' } }],
  }
  await expect(client.answer(id(1), id(8), input, id(9))).rejects.toSatisfy(
    (value) =>
      ((error) =>
        error instanceof IntakeRequestError &&
        error.status === 422 &&
        error.code === 'invalid_answer' &&
        error.stepId === 'left')(value) === true,
  )
  const { step_id: _step, ...unnamed } = body
  const plain = processingClient('http://127.0.0.1:4310', '', async () =>
    Response.json(unnamed, { status: 422 }),
  )
  await expect(plain.answer(id(1), id(8), input, id(9))).rejects.toSatisfy(
    (value) =>
      ((error) => error instanceof IntakeRequestError && error.stepId === undefined)(value) ===
      true,
  )
})

test('an attention question item carries each step kind and assumption', () => {
  const item = {
    key: `question:${id(8)}`,
    group: 'question',
    tab: 'processing',
    title: 'Same Part, count and place',
    detail: 'Working on ATmega328P-AU.',
    route: `${id(1)}/processing/research/${id(8)}`,
    question: {
      steps: [
        { kind: 'choice', options: 2, assumption: 'Working on ATmega328P-AU.' },
        { kind: 'number', assumption: 'Estimated 380.' },
        { kind: 'text', assumption: 'Drawer R4.' },
      ],
    },
  }
  validate('AttentionItem', item)
  assert.throws(() =>
    validate('AttentionItem', {
      ...item,
      question: { steps: [{ kind: 'choice', options: 1, assumption: null }] },
    }),
  )
  // Every step carries its assumption.
  assert.throws(() =>
    validate('AttentionItem', {
      ...item,
      question: { steps: [{ kind: 'text', assumption: null }] },
    }),
  )
})

test('an answered question carries its answer in full or with its values omitted', () => {
  const answered = {
    ...questionBase,
    state: 'answered',
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'Torn label.',
    steps: [{ ...numberStep, prompt: 'How many?', assumption: 'Ten.' }],
    session_history: true,
  }
  const full = {
    answer_id: id(9),
    answered_at: '2026-11-24T02:08:00.000Z',
    values: [{ step_id: 'left', prompt: 'How many?', text: '186 counted', truncated: false }],
    effects: [{ kind: 'quantity', lot_id: id(1), value: '186', basis: 'counted' }],
    delivery: { state: 'read', read_at: '2026-11-24T02:09:00.000Z' },
  }
  validate('ProcessingQuestion', { ...answered, answer: full })
  // Delivery is absent when the answer has no inbox item.
  const { delivery: _delivery, ...runnerAnswer } = full
  validate('ProcessingQuestion', { ...answered, answer: runnerAnswer })
  validate('ProcessingQuestion', {
    ...answered,
    answer: { answered_at: full.answered_at, values_omitted: true, delivery: full.delivery },
  })
  // The state-only tier has no member; every tier keeps the session-history flag.
  validate('ProcessingQuestion', answered)
  validate('ProcessingQuestion', { ...answered, state: 'superseded', replaced_by: id(10) })

  assert.ok(
    issuePaths('ProcessingQuestion', {
      ...answered,
      answer: { ...full, values: [{ ...full.values[0], text: 'x'.repeat(201) }] },
    }).length,
  )
  assert.ok(
    issuePaths('ProcessingQuestion', {
      ...answered,
      answer: { answered_at: full.answered_at, values_omitted: true, values: full.values },
    }).length,
  )
  assert.ok(
    issuePaths('ProcessingQuestion', {
      ...answered,
      answer: { ...full, delivery: { state: 'sent', read_at: null } },
    }).length,
  )
})

test('a /2 ask may name the earlier question it replaces', () => {
  validate('SessionAskArgsV2', { ...ask, replaces: id(4) })
  assert.deepEqual(issuePaths('SessionAskArgsV2', { ...ask, replaces: 'q1' }), ['/replaces'])
})

const figure = {
  source: { kind: 'evidence_page', evidence_id: id(20), version_id: id(21), page: 1 },
  view: {
    region: { x: 1840, y: 1210, width: 900, height: 500 },
    quarter_turns: 1,
    straighten_millidegrees: -2500,
  },
  marks: [
    { kind: 'box', geometry: { x: 7000, y: 3000, width: 2000, height: 3000 } },
    { kind: 'label', at: { x: 6000, y: 8000 }, label: 'Worn: B or nothing?' },
    { kind: 'arrow', geometry: { from: { x: 1000, y: 9000 }, to: { x: 3000, y: 6000 } } },
  ],
  caption: 'The worn suffix, boxed',
  why: 'The last letters are worn; P-AU and PB-AU differ only in that B.',
}

test('a /2 ask may carry up to 5 figures with up to 8 marks, and a preview flag', () => {
  validate('SessionAskArgsV2', { ...ask, figures: [figure] })
  validate('SessionAskArgsV2', { ...ask, figures: Array(5).fill(figure), preview: true })
  const marks = Array(8).fill({
    kind: 'circle',
    geometry: { x: 0, y: 0, width: 10000, height: 10000 },
  })
  validate('SessionAskArgsV2', { ...ask, figures: [{ ...figure, marks }] })
  assert.deepEqual(issuePaths('SessionAskArgsV2', { ...ask, figures: Array(6).fill(figure) }), [
    '/figures',
  ])
  assert.deepEqual(issuePaths('SessionAskArgsV2', { ...ask, figures: [] }), ['/figures'])
  assert.deepEqual(
    issuePaths('SessionAskArgsV2', {
      ...ask,
      figures: [{ ...figure, marks: [...marks, marks[0]] }],
    }),
    ['/figures/0/marks'],
  )
  assert.deepEqual(issuePaths('SessionAskArgsV2', { ...ask, preview: false }), ['/preview'])
})

test('a figure bounds its caption, why, mark labels, source and view', () => {
  const paths = (changed: object) =>
    issuePaths('SessionAskArgsV2', { ...ask, figures: [{ ...figure, ...changed }] })
  assert.deepEqual(paths({ caption: 'c'.repeat(80) }), [])
  assert.ok(paths({ caption: 'c'.repeat(81) }).includes('/figures/0/caption'))
  assert.ok(paths({ caption: ' ' }).includes('/figures/0/caption'))
  assert.deepEqual(paths({ why: 'w'.repeat(200) }), [])
  assert.ok(paths({ why: 'w'.repeat(201) }).includes('/figures/0/why'))
  const label = (text: string) =>
    paths({ marks: [{ kind: 'label', at: { x: 5000, y: 5000 }, label: text }] })
  assert.deepEqual(label('l'.repeat(40)), [])
  assert.ok(label('l'.repeat(41)).some((path) => path.startsWith('/figures/0/marks/0')))
  assert.ok(
    paths({ marks: [{ kind: 'box', geometry: { x: 1.2, y: 0, width: 1000, height: 1000 } }] }).some(
      (path) => path.startsWith('/figures/0/marks/0'),
    ),
  )
  assert.ok(paths({ marks: [{ kind: 'label', at: { x: 5000, y: 5000 } }] }).length > 0)
  assert.ok(paths({ source: { ...figure.source, kind: 'web_page' } }).length > 0)
  assert.ok(paths({ source: { ...figure.source, page: 31 } }).includes('/figures/0/source/page'))
  const view = (changed: object) => paths({ view: { ...figure.view, ...changed } })
  assert.deepEqual(view({ quarter_turns: 3 }), [])
  assert.ok(view({ quarter_turns: 4 }).includes('/figures/0/view/quarter_turns'))
  assert.ok(view({ quarter_turns: -1 }).includes('/figures/0/view/quarter_turns'))
  assert.deepEqual(view({ straighten_millidegrees: 15000 }), [])
  assert.deepEqual(view({ straighten_millidegrees: -15000 }), [])
  assert.ok(
    view({ straighten_millidegrees: 15001 }).includes('/figures/0/view/straighten_millidegrees'),
  )
  assert.ok(
    view({ straighten_millidegrees: -15001 }).includes('/figures/0/view/straighten_millidegrees'),
  )
  assert.ok(
    view({ straighten_millidegrees: 1.5 }).includes('/figures/0/view/straighten_millidegrees'),
  )
  assert.ok(
    view({ region: { x: 0, y: 0, width: 0, height: 5 } }).includes('/figures/0/view/region/width'),
  )
})

test('the read model carries a /2 question’s figures with their state and page size', () => {
  const question = {
    id: id(30),
    job_id: id(31),
    attempt_id: id(32),
    input_sha256: digest('a'),
    revision: '1',
    state: 'open',
    subject_id: id(1),
    schema_version: 'bench-intake-question/2',
    fields: ['identity'],
    reason: 'Worn marking.',
    steps: [choiceStep],
  }
  const shown = {
    ...figure,
    state: 'ready',
    evidence_label: 'IMG_3020',
    document: false,
    page_width: 4032,
    page_height: 3024,
    sizes: [
      { size: 'thumb', width: 480, height: 360 },
      { size: 'view', width: 1024, height: 768 },
    ],
  }
  validate('ProcessingQuestion', { ...question, figures: [shown] })
  for (const state of ['preparing', 'failed', 'removed']) {
    validate('ProcessingQuestion', { ...question, figures: [{ ...shown, state }] })
  }
  assert.ok(
    issuePaths('ProcessingQuestion', { ...question, figures: [{ ...shown, state: 'queued' }] })
      .length > 0,
  )
})

test('a number step may suggest up to five quantities, each exact and with a short reason', () => {
  const suggesting = (suggestions: unknown) => ({
    ...ask,
    steps: [{ ...numberStep, answer: { kind: 'number', suggestions } }],
  })
  const counts = (n: number) => Array.from({ length: n }, (_, index) => ({ value: `${index + 1}` }))
  validate('SessionAskArgsV2', suggesting([{ value: '33', detail: '25 + 8, as written' }]))
  validate('SessionAskArgsV2', suggesting(counts(5)))
  const refused = [
    [],
    counts(6),
    [{ value: 'about 33' }],
    [{ value: '33.0' }],
    [{ value: '33', detail: ' ' }],
    [{ value: '33', detail: 'x'.repeat(161) }],
  ]
  for (const suggestions of refused) {
    const paths = issuePaths('SessionAskArgsV2', suggesting(suggestions))
    assert.ok(
      paths.some((path) => path.startsWith('/steps/0/answer')),
      JSON.stringify(suggestions),
    )
  }
})
