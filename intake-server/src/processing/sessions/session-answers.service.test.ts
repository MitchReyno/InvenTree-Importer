import type { RevisionChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LOTS } from '#test/support/fake-manual-batch.ts'
import { PART } from '#test/support/fake-manual-run.ts'
import {
  ASKER,
  ATTEMPT,
  COUNTED,
  fakeQuestion,
  PLACED,
  QUESTION,
  RELIED_ON,
  RELYING,
} from '#test/support/fake-question.ts'

useSystemClock()

const [LOT, OTHER_LOT] = LOTS as [string, string]
/** The quantity the lot had already. */
const SAME = { step_id: 'count', value: { kind: 'number', value: '10', basis: 'counted' } } as const
const inWords = { step_id: 'count', value: { kind: 'text', text: 'About a dozen' } } as const
type Count = typeof COUNTED | typeof SAME | typeof inWords
const byLot = () => fakeQuestion({ about: LOT, asker: LOT })
/** The quantity Capture holds for the lot, as its latest selection. */
const quantityOf = ({ tables }: ReturnType<typeof fakeQuestion>) => {
  const { value } = tables
    .capture_selection!.filter((row) => row.subject_id === LOT && row.field === 'quantity')
    .at(-1)!
  return typeof value === 'string' ? (JSON.parse(value) as object) : value
}
const notes = ({ tables }: ReturnType<typeof fakeQuestion>) =>
  tables.capture_note!.map(({ text }) => text)

describe('session-answers.service', () => {
  test('an answer sets the lot’s quantity, notes the rest and reaches its session', async () => {
    const setup = byLot()
    const { answer, tables, told } = setup

    const receipt = await answer([COUNTED, PLACED])

    assert.deepInclude(receipt, { question_id: QUESTION, attempt_id: ATTEMPT })
    assert.strictEqual(receipt.capture_revision, '3', 'an edit for each')
    assert.deepEqual(quantityOf(setup), { mode: 'set', value: '12' })
    assert.include(notes(setup), 'Where is it kept? — Drawer R4')
    assert.strictEqual(tables.processing_question![0]!.state, 'answered')
    assert.deepEqual(told(ASKER), [
      { question_id: QUESTION, answer_id: receipt.answer_id, steps: [COUNTED, PLACED] },
    ])
    assert.lengthOf(tables.ui_event!, 2, 'capture and processing, each once')
  })

  describe('another session relying on the field', () => {
    const changesTold = async (count: Count) => {
      const setup = byLot()
      setup.state.relied = LOT
      await setup.answer([count, PLACED])
      const [notice] = setup.told(RELYING)
      assert.include(notice!.reason, 'A question was answered')
      return (notice!.changes as RevisionChangeDto[]).filter(({ kind }) => kind !== 'proposal')
    }

    test('is told the answer and what it changed in Capture', async () => {
      const [answered, field, ...rest] = await changesTold(COUNTED)

      assert.deepInclude(answered, { kind: 'answer', steps: [COUNTED, PLACED] })
      assert.deepEqual(field, {
        kind: 'field',
        subject_id: LOT,
        field: 'quantity',
        from: '10',
        to: '12',
      } as RevisionChangeDto)
      assert.deepEqual(rest, [])
    })

    test('is told the answer alone where the quantity stands', async () => {
      for (const count of [inWords, SAME]) {
        assert.deepEqual(
          (await changesTold(count)).map(({ kind }) => kind),
          ['answer'],
        )
      }
    })
  })

  describe('another session whose work names the quantity', () => {
    /** The lead asks, or the session itself: a lot has one Research, whose work alone names values. */
    const toldOf = async (count: Count, owner = RELYING) => {
      const setup = owner === ASKER ? byLot() : fakeQuestion({ about: LOT, asker: null })
      Object.assign(setup.state, { relied: LOT, named: '10', owner })
      await setup.answer([count, PLACED])
      return {
        staled: setup.staled,
        kinds: setup
          .told(RELYING)
          .map(({ changes }) => (changes as RevisionChangeDto[]).map(({ kind }) => kind)),
        about: setup.told(RELYING)[0]?.fields,
        first: (setup.told(RELYING)[0]?.changes as RevisionChangeDto[] | undefined)?.[0],
        asker: setup.told(ASKER).length,
      }
    }

    test('is told every step and field asked about beside its new value, once', async () => {
      const { first, ...rest } = await toldOf(COUNTED)

      assert.deepInclude(first, { kind: 'answer', steps: [COUNTED, PLACED] })
      assert.deepEqual(rest, {
        about: ['quantity', 'markings'],
        staled: [RELIED_ON],
        kinds: [['answer', 'value', 'proposal']],
        asker: 1,
      })
    })

    test('is told every step of an answer that confirms it, its work still current', async () => {
      const { first, ...rest } = await toldOf(SAME)

      assert.deepInclude(first, { kind: 'answer', steps: [SAME, PLACED] })
      assert.deepEqual(rest, {
        about: ['quantity', 'markings'],
        staled: [],
        kinds: [['answer']],
        asker: 1,
      })
    })

    test('is told nothing more when it is the one that asked', async () => {
      for (const count of [COUNTED, SAME]) {
        const { kinds, asker } = await toldOf(count, ASKER)
        assert.deepEqual([kinds, asker], [[], 1], count.value.value)
      }
    })
  })

  test('what rests on the answered fields is stale, the asker’s own work too, untold', async () => {
    const setup = byLot()
    Object.assign(setup.state, { relied: LOT, owner: ASKER })

    await setup.answer([COUNTED, PLACED])

    assert.deepEqual(setup.superseded, [
      { subject: LOT, fields: ['quantity', 'markings'], countsFacts: false },
    ])
    assert.deepEqual(setup.staled, [RELIED_ON])
    assert.lengthOf(setup.told(ASKER), 1, 'only its answer')
  })

  test('a facts record’s count is stale only while the lot has no quantity set', async () => {
    const setup = byLot()
    const { tables } = setup
    tables.capture_selection = tables.capture_selection!.filter(
      ({ field, subject_id }) => field !== 'quantity' || subject_id !== LOT,
    )

    await setup.answer([inWords, PLACED])

    assert.isTrue(setup.superseded[0]!.countsFacts)
  })

  test('an answer about a Part is about every lot of it', async () => {
    const setup = fakeQuestion({ about: PART, asker: null })
    setup.state.relied = OTHER_LOT

    await setup.answer([inWords, PLACED])

    assert.deepEqual(
      setup.superseded.map(({ subject }) => subject),
      [PART, LOT, OTHER_LOT],
    )
    assert.include(setup.told(RELYING)[0]!.reason, "about this lot's Part")
  })

  test('an answer about a Part reaches work that only names a lot’s quantity, still current', async () => {
    const setup = fakeQuestion({ about: PART, asker: null })
    Object.assign(setup.state, { relied: OTHER_LOT, named: '10', byField: false })

    await setup.answer([inWords, PLACED])

    assert.deepEqual(setup.staled, [])
    const [item, ...more] = setup.told(RELYING)
    assert.deepEqual(more, [])
    const [answered, ...rest] = item!.changes as RevisionChangeDto[]
    assert.deepInclude(answered, { kind: 'answer', steps: [inWords, PLACED] })
    assert.deepEqual(rest, [])
  })

  test('an answer about a Part is sent once to a session two of its lots lead to', async () => {
    const setup = fakeQuestion({ about: PART, asker: null })
    Object.assign(setup.state, { relied: LOT, named: '10', byField: false, cites: OTHER_LOT })

    await setup.answer([inWords, PLACED])

    assert.include(setup.staled, RELIED_ON)
    assert.deepEqual(
      setup
        .told(RELYING)
        .map(({ changes }) => (changes as RevisionChangeDto[]).map(({ kind }) => kind)),
      [['answer'], ['proposal', 'proposal']],
      'then its output and the identity it started from, stale',
    )
  })

  test('a count needs a lot to be of', async () => {
    const setup = fakeQuestion({ about: null, asker: null })

    await expect(setup.answer([COUNTED, PLACED])).rejects.toMatchObject({
      code: 'invalid_answer',
      statusCode: 422,
    })
    await setup.answer([inWords, PLACED], {}, 'in words')
    assert.include(notes(setup).at(-1), 'About a dozen')
  })

  test('an answer to a question that has moved on is refused, and changes nothing', async () => {
    const attempt = async (
      change: Parameters<ReturnType<typeof byLot>['answer']>[1],
      arrange = (_setup: ReturnType<typeof byLot>) => {},
    ) => {
      const setup = byLot()
      arrange(setup)
      const code = await setup.answer([COUNTED, PLACED], change).then(
        () => 'answered',
        (error: { code?: string }) => error.code,
      )
      assert.strictEqual(setup.revision(), code === 'answered' ? '3' : '1')
      return code
    }

    assert.strictEqual(await attempt({}), 'answered')
    assert.strictEqual(await attempt({ expected_question_revision: '2' }), 'stale_question')
    assert.strictEqual(await attempt({ input_sha256: 'f'.repeat(64) }), 'stale_question')
    assert.strictEqual(
      await attempt({}, ({ tables }) => {
        tables.processing_question![0]!.state = 'superseded'
      }),
      'stale_question',
    )
    assert.strictEqual(
      await attempt({}, ({ tables }) => {
        tables.processing_job![0]!.current_attempt_id = testId('a', 2)
      }),
      'stale_question',
    )
    assert.strictEqual(
      await attempt({}, ({ tables }) => {
        tables.processing_question = []
      }),
      'question_not_found',
    )
  })

  test('an answer its session’s inbox cannot hold is refused before any edit', async () => {
    const setup = byLot()
    setup.state.bytes = 32_769

    await expect(setup.answer([COUNTED, PLACED])).rejects.toMatchObject({ code: 'invalid_answer' })
    assert.strictEqual(setup.revision(), '1')

    setup.state.bytes = 32_768
    await setup.answer([COUNTED, PLACED])
    assert.strictEqual(setup.revision(), '3')
  })
})
