import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LOTS } from '#test/support/fake-manual-batch.ts'
import { ASKER, COUNTED, fakeQuestion, PLACED } from '#test/support/fake-question.ts'

useSystemClock()

const LOT = LOTS[0]!

describe('answers.service', () => {
  test('an answer sent again is the same receipt, under its own key or a new one', async () => {
    const { answer, revision, tables, told } = fakeQuestion({ about: LOT, asker: LOT })
    const sent = { expected_capture_revision: revision() }

    const receipt = await answer([COUNTED, PLACED], sent)

    assert.deepEqual(await answer([COUNTED, PLACED], sent), receipt)
    assert.deepEqual(await answer([COUNTED, PLACED], sent, 'a new key'), receipt)
    assert.lengthOf(tables.processing_answer!, 1)
    assert.lengthOf(told(ASKER), 1)
    assert.strictEqual(revision(), '3')
  })

  test('another answer to an answered question is a conflict', async () => {
    const { answer, revision, tables } = fakeQuestion({ about: LOT, asker: LOT })
    const sent = { expected_capture_revision: revision() }
    await answer([COUNTED, PLACED], sent)
    const other = { step_id: 'where', value: { kind: 'text', text: 'Drawer R5' } } as const

    await expect(answer([COUNTED, other], sent, 'a new key')).rejects.toMatchObject({
      code: 'payload_conflict',
    })
    assert.lengthOf(tables.processing_answer!, 1)
  })

  test('an answer against an earlier capture is refused', async () => {
    const { answer, recount, tables } = fakeQuestion({ about: LOT, asker: LOT })
    await recount(LOT, '7')

    await expect(
      answer([COUNTED, PLACED], { expected_capture_revision: '1' }),
    ).rejects.toMatchObject({ code: 'revision_conflict' })
    assert.deepEqual(tables.processing_answer, [])
  })
})
