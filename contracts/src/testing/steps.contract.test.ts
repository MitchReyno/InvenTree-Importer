import { assert, describe, test } from 'vitest'
import { checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { CaptureStepInput, checkEvents, ProcessingStepInput, raised } from './steps.ts'

describe('steps', () => {
  test('a counter rises exactly, up to the int64 maximum', () => {
    assert.strictEqual(raised('9007199254740993', 2), '9007199254740995')
    assert.strictEqual(raised('9223372036854775806', 1), '9223372036854775807')
    assert.throws(() => raised('9223372036854775807', 1), /^step_counter_overflow/)
  })

  test('a revision rises only with an event', () => {
    checkEvents(1, true)
    checkEvents(0, false)
    assert.throws(() => checkEvents(0, true), 'step_revision_without_event')
  })

  test('a step raises what it names by ID, by a whole number above nothing', () => {
    const lots = (raises: object) =>
      checkedPart('Step', CaptureStepInput, { events: 1, lots: raises })

    lots({ [TEST_IDS.lot]: 1 })
    for (const wrong of [{ [TEST_IDS.lot]: 0 }, { [TEST_IDS.lot]: 1.5 }, { lot: 1 }]) {
      assert.throws(() => lots(wrong), /^Step refuses the built value: \/lots/)
    }
  })

  test('a step names its events, and nothing it does not know', () => {
    for (const schema of [CaptureStepInput, ProcessingStepInput]) {
      const step = (value: object) => checkedPart('Step', schema, value)

      step({ events: 0 })
      for (const wrong of [{}, { events: -1 }, { events: 1, extra: 1 }]) {
        assert.throws(() => step(wrong), /^Step refuses the built value: /)
      }
    }
  })
})
