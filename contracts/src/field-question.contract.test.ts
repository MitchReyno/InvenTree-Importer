import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import type { AgentDecisionSettingsDto } from './agents.ts'
import { fieldQuestions } from './field-question.ts'
import { FieldQuestion } from './field-questions.ts'
import { lotFields, operatorGiven } from './lot-fields.ts'
import type { ExamineFactsV1Dto, ExamineIdentityV2Dto } from './processing.ts'
import {
  TEST_IDS,
  captureLot,
  captureSnapshot,
  examineFacts,
  examineIdentity,
  processingJob,
  processingSnapshot,
  testId,
} from './testing/index.ts'

const PROVISIONAL: AgentDecisionSettingsDto = {
  low_confidence: 'provisional',
  important_fields: ['quantity'],
}
const HOLDING: AgentDecisionSettingsDto = { ...PROVISIONAL, low_confidence: 'holding' }
const photo = { kind: 'media_version' as const, version_id: TEST_IDS.version }
const material = (prompt: string, free_text = true) => ({ prompt, free_text })

/** The lot's questions after Examine publishes `facts` and `identity`, as an agent lot records them. */
function asked(
  settings: AgentDecisionSettingsDto,
  {
    facts,
    identity,
    makers = [],
  }: { facts?: ExamineFactsV1Dto; identity?: ExamineIdentityV2Dto; makers?: string[] },
) {
  const quantity = facts?.quantity
  // Publishing records a determined quantity as the agent lot's estimate (`recordLotEstimate`).
  const estimate = quantity && 'value' in quantity ? { estimated_quantity: quantity.value } : {}
  const capture = captureSnapshot({
    revision: '2',
    lots: [captureLot({ origin: 'agent', revision: '2', ...estimate })],
    observations: makers.map((label, index) => ({
      id: testId('9', index + 1),
      target_context_id: TEST_IDS.targetContext,
      model: 'company',
      pk: String(61 + index),
      label,
      mapping: { kind: 'company', manufacturer: true, supplier: false },
      observed_at: '2026-12-01T00:00:00.000Z',
    })),
  })
  const proposals = [identity, facts].flatMap((value, index) =>
    value
      ? [
          {
            id: `3c8d2e51-6e3b-4f9c-8d22-00000000060${index}`,
            message_id: `3c8d2e51-6e3b-4f9c-8d22-00000000070${index}`,
            value,
            currentness: { state: 'current' as const },
          },
        ]
      : [],
  )
  const processing = processingSnapshot(capture, {
    jobs: [processingJob({ stage: 'examine', subject_id: null, state: 'ready', proposals })],
  })
  const fields = lotFields({ capture, processing, mediaKinds: new Map() }, TEST_IDS.lot)
  const questions = fieldQuestions(TEST_IDS.lot, fields, settings)
  for (const { question } of questions) {
    assert.isTrue(Value.Check(FieldQuestion, question), JSON.stringify(question))
  }
  return questions
}

const lowQuantity = (
  alternatives?: string[],
  question = material('How many resistors are in the bag?'),
) =>
  examineFacts({
    quantity: {
      value: '50',
      basis: 'Estimated from how full the bag is.',
      confidence: 'low',
      sources: [photo],
      ...(alternatives
        ? {
            alternatives: alternatives.map((value) => ({
              value,
              confidence: 'medium' as const,
              sources: [photo],
            })),
          }
        : {}),
      question,
    },
  })

describe('fieldQuestions', () => {
  test('a Low quantity with an alternative is a choice of Keep and the alternative, with a typed number', () => {
    const [only] = asked(PROVISIONAL, { facts: lowQuantity(['100']) })
    assert.strictEqual(only.question.field, 'quantity')
    assert.strictEqual(only.question.prompt, 'How many resistors are in the bag?')
    assert.deepEqual(only.question.step.answer, {
      kind: 'choice',
      options: [
        { id: '0', label: 'Keep 50', detail: 'Low, 1 source' },
        { id: '1', label: '100', detail: 'Medium, 1 source' },
      ],
      other: true,
    })
    assert.strictEqual(only.question.step.assumption, 'Uses 50 until answered')
    assert.isUndefined(only.question.read_as)
    assert.deepEqual(
      only.values.map((value) => value.value),
      ['50', '100'],
    )
    const [held] = asked(HOLDING, { facts: lowQuantity(['100']) })
    assert.strictEqual(held.question.step.assumption, 'Held until answered')
    assert.notStrictEqual(held.question.basis, only.question.basis)
  })

  test('a quantity to choose takes another number even when the material allows no typed answer', () => {
    const [only] = asked(PROVISIONAL, {
      facts: lowQuantity(['100'], material('How many?', false)),
    })
    assert.deepInclude(only.question.step.answer, { kind: 'choice', other: true })
  })

  test('a lone value is a number step whose assumption follows the setting, and is named as read', () => {
    const [used] = asked(PROVISIONAL, { facts: lowQuantity() })
    assert.deepEqual(used.question.step.answer, { kind: 'number' })
    assert.strictEqual(used.question.step.assumption, 'Uses 50 until answered')
    assert.deepEqual(used.question.read_as, ['50'])
    const [held] = asked(HOLDING, { facts: lowQuantity() })
    assert.strictEqual(held.question.step.assumption, 'Held until answered')
  })

  test('an important quantity nobody could read is a held number step', () => {
    const facts = examineFacts({
      quantity: { determined: false, why: 'The bag is opaque.', question: material('How many?') },
    })
    const [only] = asked(PROVISIONAL, { facts })
    assert.deepEqual(only.question.step.answer, { kind: 'number' })
    assert.strictEqual(only.question.step.assumption, 'Held until answered')
    assert.isUndefined(only.question.read_as)
  })

  test('a condition no stock status takes is named as read, never offered or assumed', () => {
    const facts = examineFacts({
      condition: {
        value: 'ex-equipment, cleaned',
        confidence: 'low',
        sources: [photo],
        alternatives: [{ value: 'used', confidence: 'low', sources: [photo] }],
        question: material('What condition are these in?'),
      },
    })
    const condition = asked(PROVISIONAL, { facts }).find(
      ({ question }) => question.field === 'condition',
    )
    assert.ok(condition)
    assert.deepEqual(condition.question.step.answer, { kind: 'text' })
    assert.deepEqual(condition.question.read_as, ['ex-equipment, cleaned', 'used'])
    assert.strictEqual(condition.question.step.assumption, 'Left blank until answered')
  })

  test('a packaging option stands for the record’s own value by its index', () => {
    const facts = examineFacts({
      packaging: {
        value: { kind: 'Cut tape', seal: 'opened' },
        confidence: 'low',
        sources: [photo],
        alternatives: [
          { value: { kind: 'Reel', seal: 'sealed' }, confidence: 'low', sources: [photo] },
        ],
        question: material('How is it packed?', false),
      },
    })
    const packaging = asked(PROVISIONAL, { facts }).find(
      ({ question }) => question.field === 'packaging',
    )
    assert.ok(packaging)
    const answer = packaging.question.step.answer
    assert.strictEqual(answer.kind, 'choice')
    assert.isFalse(answer.kind === 'choice' && answer.other)
    assert.deepEqual(packaging.values[1].value, { kind: 'Reel', seal: 'sealed' })
  })

  test('more than six candidates offer the first six and a typed answer, each with its reason cut short', () => {
    const reason = 'Read from the reel label under glare; '.repeat(8)
    const identity = examineIdentity({
      candidates: Array.from({ length: 8 }, (_, index) => ({
        mpn: `1N414${index}`,
        confidence: index === 0 ? ('low' as const) : ('medium' as const),
        reason,
        sources: [photo],
      })),
      questions: { mpn: material('Which part number is on the reel?', false) },
    })
    const mpn = asked(PROVISIONAL, { identity }).find(({ question }) => question.field === 'mpn')
    assert.ok(mpn)
    const answer = mpn.question.step.answer
    assert.strictEqual(answer.kind, 'choice')
    if (answer.kind === 'choice') {
      assert.lengthOf(answer.options, 6)
      assert.isTrue(answer.other)
      assert.strictEqual(answer.options[0].label, 'Keep 1N4140')
      // The value kept gives its reason as the others do.
      for (const [index, level] of ['Low', 'Medium', 'Medium'].entries()) {
        const detail = answer.options[index].detail!
        assert.isTrue(detail.startsWith(`${level}, 1 source. Read from the reel label`), detail)
      }
      assert.isAtMost(answer.options[1].detail!.length, 160)
      assert.isTrue(answer.options[1].detail!.endsWith('…'))
    }
  })

  test('every value the agent read is named, each cut to eighty characters', () => {
    const long = (index: number) => `${index} ex-equipment, cleaned and re-tinned `.repeat(6)
    const facts = examineFacts({
      condition: {
        value: long(0),
        confidence: 'low',
        sources: [photo],
        alternatives: Array.from({ length: 4 }, (_, index) => ({
          value: long(index + 1),
          confidence: 'low',
          sources: [photo],
        })),
        question: material('What condition are these in?'),
      },
    })
    const [{ question }] = asked(PROVISIONAL, { facts })
    assert.lengthOf(question.read_as!, 5)
    assert.isTrue(Value.Check(FieldQuestion, question))
    for (const [index, entry] of question.read_as!.entries()) {
      assert.lengthOf(entry, 80)
      assert.isTrue(entry.startsWith(`${index} `) && entry.endsWith('…'), entry)
    }
  })

  test('an identity question carries its options in full and the agent’s current values', () => {
    const long = `LTST-${'9'.repeat(120)}`
    const identity = examineIdentity({
      candidates: [
        { mpn: long, manufacturer: 'Lite-On', confidence: 'low', sources: [photo] },
        { mpn: 'LTST-C190', manufacturer: 'Kingbright', confidence: 'low', sources: [photo] },
        { mpn: 'LTST-C170', confidence: 'low', sources: [photo] },
      ],
      questions: { mpn: material('Which MPN?'), manufacturer: material('Who made it?') },
    })
    const questions = asked(PROVISIONAL, { identity }).map((item) => item.question)
    const mpn = questions.find((question) => question.field === 'mpn')!
    assert.isTrue(mpn.step.answer.kind === 'choice')
    if (mpn.step.answer.kind === 'choice') {
      // The label is shortened and says Keep, so it can't stand for the value.
      assert.isTrue(mpn.step.answer.options[0].label.startsWith('Keep LTST-'))
      assert.isAtMost(mpn.step.answer.options[0].label.length, 80)
    }
    assert.deepEqual(mpn.identity, {
      // Each with the manufacturer read beside it, and none where the candidate names none.
      options: [
        { value: long, manufacturer: 'Lite-On' },
        { value: 'LTST-C190', manufacturer: 'Kingbright' },
        { value: 'LTST-C170' },
      ],
      mpn: long,
      manufacturer: 'Lite-On',
    })
    const maker = questions.find((question) => question.field === 'manufacturer')!
    assert.deepEqual(maker.identity, {
      options: [{ value: 'Lite-On' }, { value: 'Kingbright' }],
      mpn: long,
      manufacturer: 'Lite-On',
    })
    for (const question of questions) {
      assert.isTrue(Value.Check(FieldQuestion, question))
    }
    const [quantity] = asked(PROVISIONAL, { facts: lowQuantity() })
    assert.notProperty(quantity.question, 'identity')
  })

  test('candidates sharing an MPN under different makers are told apart by the manufacturer question', () => {
    const identity = examineIdentity({
      candidates: [
        { mpn: 'LM317T', manufacturer: 'Texas Instruments', confidence: 'low', sources: [photo] },
        { mpn: 'LM317T', manufacturer: 'STMicroelectronics', confidence: 'low', sources: [photo] },
      ],
      questions: { mpn: material('Which MPN?'), manufacturer: material('Who made it?') },
    })
    const questions = asked(PROVISIONAL, { identity }).map((item) => item.question)
    const maker = questions.find((question) => question.field === 'manufacturer')
    assert.deepEqual(maker?.identity?.options, [
      { value: 'Texas Instruments' },
      { value: 'STMicroelectronics' },
    ])
    assert.isDefined(questions.find((question) => question.field === 'mpn'))
  })

  describe('a manufacturer Capture would refuse as a new one', () => {
    const fits = `${'N'.repeat(97)} Ω😀`
    const long = `${fits}s`
    const candidate = (manufacturer: string, mpn = 'LM317T', confidence = 'low' as const) => ({
      mpn,
      manufacturer,
      confidence,
      sources: [photo],
    })
    const questions = { mpn: material('Which MPN?'), manufacturer: material('Who made it?') }
    const shown = (...given: Parameters<typeof asked>) => {
      const all = asked(...given).map((item) => item.question)
      const of = (field: string) => all.find((question) => question.field === field)!
      return { mpn: of('mpn'), maker: of('manufacturer') }
    }

    test('is named as read and not offered, as another candidate', () => {
      const candidates = [candidate('Kingbright'), candidate('Lite-On'), candidate(long, 'LM317')]
      const { mpn, maker } = shown(PROVISIONAL, {
        identity: examineIdentity({ candidates, questions }),
      })
      assert.deepEqual(maker.identity!.options, [{ value: 'Kingbright' }, { value: 'Lite-On' }])
      assert.lengthOf(maker.read_as!, 1)
      assert.match(maker.read_as![0], /^N+…$/)
      // Choosing its MPN would fill the same name in.
      assert.deepEqual(mpn.identity!.options, [
        { value: 'LM317T', manufacturer: 'Kingbright' },
        { value: 'LM317' },
      ])
      assert.isUndefined(mpn.read_as, 'the manufacturer question names it')
    })

    test('is neither kept, assumed nor filled in, as the value shown', () => {
      const candidates = [candidate(long), candidate('Kingbright'), candidate('Lite-On')]
      const { maker } = shown(PROVISIONAL, { identity: examineIdentity({ candidates, questions }) })
      assert.deepEqual(maker.identity, {
        options: [{ value: 'Kingbright' }, { value: 'Lite-On' }],
        mpn: 'LM317T',
      })
      assert.strictEqual(maker.step.assumption, 'Left blank until answered')
      assert.lengthOf(maker.read_as!, 1)
    })

    test('is named on the MPN question when its own isn’t asked', () => {
      const identity = examineIdentity({
        candidates: [candidate('Lite-On'), candidate('Kingbright', 'LM317')],
        maker: { name: long, method: 'text', confidence: 'high', sources: [photo] },
        questions: { mpn: questions.mpn },
      })
      const { mpn, maker } = shown(PROVISIONAL, { identity })
      assert.isUndefined(maker)
      assert.notProperty(mpn.identity, 'manufacturer')
      assert.notProperty(mpn.identity!.options[0], 'manufacturer')
      assert.lengthOf(mpn.read_as!, 1)
      assert.match(mpn.read_as![0], /^manufacturer N+…$/)
    })

    test('is named however many were read, on either question', () => {
      const name = (index: number) => `${index} ${long}`
      const given = {
        candidates: Array.from({ length: 8 }, (_, index) => candidate(name(index), 'LM317T')),
        maker: {
          name: name(8),
          method: 'text' as const,
          confidence: 'low' as const,
          sources: [photo],
        },
      }
      const numbers = (texts: string[]) => texts.map((text) => text.match(/\d(?= N)/)?.[0]).sort()
      const all = Array.from({ length: 9 }, (_, index) => String(index))

      const { maker } = shown(PROVISIONAL, { identity: examineIdentity({ ...given, questions }) })
      assert.deepEqual(numbers(maker.read_as!), all)

      const { mpn } = shown(PROVISIONAL, {
        identity: examineIdentity({
          ...given,
          maker: { ...given.maker, confidence: 'high' },
          questions: { mpn: questions.mpn },
        }),
      })
      assert.include(mpn.read_as!, 'LM317T')
      assert.deepEqual(numbers(mpn.read_as!.filter((text) => text !== 'LM317T')), all)
    })

    test('is offered at the limit, and however it is written when it names a catalogue company', () => {
      const split = 'Lite\u0007On'
      for (const [name, makers] of [
        [fits, []],
        [long, [long.toUpperCase()]],
        [split, [split]],
      ] as const) {
        const { maker } = shown(PROVISIONAL, {
          identity: examineIdentity({
            candidates: [candidate(name), candidate('Kingbright')],
            questions,
          }),
          makers: [...makers],
        })
        assert.deepEqual(maker.identity!.options, [{ value: name }, { value: 'Kingbright' }])
        assert.strictEqual(maker.identity!.manufacturer, name)
        assert.isUndefined(maker.read_as)
      }
    })

    test('is named as read, and leaves a shorter name for the same company on offer', () => {
      const full = `Kingbright ${long}`
      const orders = [
        [full, 'Kingbright', 'Lite-On'],
        ['Lite-On', full, 'Kingbright'],
        ['Kingbright', full, 'Lite-On'],
      ]
      for (const names of orders) {
        const { maker } = shown(PROVISIONAL, {
          identity: examineIdentity({
            candidates: names.map((name) => candidate(name)),
            questions,
          }),
        })
        assert.sameMembers(
          maker.identity!.options.map((option) => option.value),
          ['Kingbright', 'Lite-On'],
          names.join(),
        )
        assert.lengthOf(maker.read_as ?? [], 1, names.join())
        assert.match(maker.read_as![0], /^Kingbright N+…$/)
      }
    })

    test('is named on the MPN question beside an MPN read with its shorter name', () => {
      const { mpn } = shown(PROVISIONAL, {
        identity: examineIdentity({
          candidates: [
            candidate('Kingbright'),
            candidate(`Kingbright ${long}`, 'LM317'),
            candidate(`Kingbright ${long} again`, 'LM318'),
          ],
          maker: { name: 'Kingbright', method: 'text', confidence: 'high', sources: [photo] },
          questions: { mpn: questions.mpn },
        }),
      })
      assert.deepEqual(mpn.identity!.options.slice(1), [{ value: 'LM317' }, { value: 'LM318' }])
      // Two such names that are the same once cut are given once.
      assert.lengthOf(mpn.read_as!, 1)
      assert.match(mpn.read_as![0], /^manufacturer Kingbright N+…$/)
    })
  })

  test('packaging read over two lines is asked, and named as read rather than offered', () => {
    const facts = examineFacts({
      packaging: {
        value: { kind: 'Cut\ntape', seal: 'sealed' },
        confidence: 'low',
        sources: [photo],
        question: material('What is it packed in?'),
      },
    })
    const [packaging] = asked(PROVISIONAL, { facts }).map((item) => item.question)
    assert.strictEqual(packaging.field, 'packaging')
    assert.strictEqual(packaging.step.answer.kind, 'text')
    assert.deepEqual(packaging.read_as, ['Cut tape, sealed'])
  })

  test('a field that is High, or that nobody asks about, has no question', () => {
    assert.deepEqual(
      asked(PROVISIONAL, { facts: examineFacts({}), identity: examineIdentity({}) }),
      [],
    )
  })
})

describe('field question size', () => {
  test('no text a question shows serializes to more than three bytes a unit', () => {
    const awkward = 'Count \u0001 the "reel" \\ \ud800 here 😀 \udc00?'
    const [{ question }] = asked(PROVISIONAL, {
      facts: lowQuantity(['60', '70'], material(awkward.repeat(14))),
    })
    const texts = [
      question.prompt,
      question.step.prompt,
      question.step.assumption,
      ...(question.step.answer.kind === 'choice'
        ? question.step.answer.options.flatMap((option) => [option.label, option.detail ?? ''])
        : []),
    ]
    for (const text of texts) {
      const bytes = Buffer.byteLength(JSON.stringify(text), 'utf8') - 2
      assert.isAtMost(bytes, 3 * text.length, JSON.stringify(text))
    }
    assert.notInclude(question.prompt, '\u0001')
    assert.include(question.prompt, '\ufffd')
    assert.include(question.prompt, '😀')
  })
})

describe('what the operator gave', () => {
  const given = (lot: Parameters<typeof captureLot>[0]) => {
    const capture = captureSnapshot({
      revision: '2',
      lots: [captureLot({ revision: '2', ...lot })],
    })
    const processing = processingSnapshot(capture, { jobs: [] })
    return operatorGiven({ capture, processing }, TEST_IDS.lot)
  }

  test('a quantity of the lot’s own is given; an agent lot’s inherited one is not', () => {
    assert.deepEqual(given({ origin: 'agent', quantity: { mode: 'set', value: '48' } }), {
      identity: false,
      quantity: true,
    })
    assert.deepEqual(given({ origin: 'agent', quantity: { mode: 'inherit' } }), {
      identity: false,
      quantity: false,
    })
  })
})
