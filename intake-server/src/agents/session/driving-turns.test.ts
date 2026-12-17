import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { drivingTurns } from '#/agents/session/driving-turns.ts'

describe('driving-turns', () => {
  test('a settled duplicate leaves the attempt protected while another run is driving', async () => {
    const tracker = drivingTurns()
    let finishFirst: () => void = () => undefined
    let finishSecond: () => void = () => undefined
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve
    })
    const second = new Promise<void>((resolve) => {
      finishSecond = resolve
    })
    tracker.track('attempt-a', first)
    tracker.track('attempt-a', second)
    tracker.track('attempt-b', Promise.resolve())
    finishFirst()
    await first
    assert.strictEqual(tracker.drivingAttemptIds().has('attempt-a'), true)
    assert.strictEqual(tracker.drivingAttemptIds().has('attempt-b'), false)
    finishSecond()
    await second
    assert.strictEqual(tracker.drivingAttemptIds().has('attempt-a'), false)
  })
})
