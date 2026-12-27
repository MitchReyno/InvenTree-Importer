import { describe, expect, it } from 'vitest'
import {
  claimGesture,
  GESTURE_GAP_MS,
  ownsGesture,
  startsGesture,
  watchWheelGestures,
} from './wheel-gesture'

let now = 0

/** A wheel event this long after the last one. */
function wheel(after: number, { ctrlKey = false, deltaY = 1 } = {}) {
  now += after
  const event = new WheelEvent('wheel', { ctrlKey, deltaY })
  Object.defineProperty(event, 'timeStamp', { value: now })

  return event
}

/** An event that starts a gesture, whatever the last test left. */
const first = () => wheel(GESTURE_GAP_MS * 2)

describe('wheel-gesture', () => {
  it('runs on while its events keep coming', () => {
    expect(startsGesture(first())).toBe(true)
    expect(startsGesture(wheel(GESTURE_GAP_MS - 1))).toBe(false)
    expect(startsGesture(wheel(GESTURE_GAP_MS - 1))).toBe(false)
    expect(startsGesture(wheel(GESTURE_GAP_MS))).toBe(true)
  })

  it('changes when the ctrl key does', () => {
    startsGesture(first())
    expect(startsGesture(wheel(1, { ctrlKey: true }))).toBe(true)
    expect(startsGesture(wheel(1, { ctrlKey: true }))).toBe(false)
  })

  it('belongs to its owner until another gesture starts', () => {
    const owner = {}
    const event = first()
    startsGesture(event)
    claimGesture(owner)

    // Every listener that sees the event gets the same answer.
    expect(startsGesture(event)).toBe(true)
    expect(ownsGesture(owner)).toBe(true)
    expect(ownsGesture({})).toBe(false)
    startsGesture(wheel(1))
    expect(ownsGesture(owner)).toBe(true)
    startsGesture(first())
    expect(ownsGesture(owner)).toBe(false)
  })

  it('is neither started nor kept going by a still event', () => {
    const owner = {}
    startsGesture(first())
    claimGesture(owner)

    expect(startsGesture(wheel(GESTURE_GAP_MS - 1, { deltaY: 0 }))).toBe(false)
    expect(ownsGesture(owner)).toBe(true)
    expect(startsGesture(wheel(1, { deltaY: 0 }))).toBe(false)
    expect(ownsGesture(owner)).toBe(false)
  })

  it('is followed across the window while anyone watches', () => {
    const owner = {}
    const stops = [watchWheelGestures(), watchWheelGestures()]
    dispatchEvent(first())
    claimGesture(owner)
    stops[0]()
    dispatchEvent(first())
    expect(ownsGesture(owner)).toBe(false)

    claimGesture(owner)
    stops[1]()
    dispatchEvent(first())
    expect(ownsGesture(owner)).toBe(true)
  })
})
