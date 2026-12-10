/**
 * The wheel gesture in progress, across the whole window. A gesture is a run of wheel events less
 * than 200 ms apart with the same ctrl key; its owner is chosen on its first event (design D2).
 * This is module state because the browser's wheel input is one stream however many previews
 * listen to it.
 */

/** Wheel events further apart than this start a new gesture. */
export const GESTURE_GAP_MS = 200

let lastTime = Number.NEGATIVE_INFINITY
let lastCtrl = false
let owner: object | null = null
let watchers = 0

/** Whether each event started a gesture, so every listener that sees it agrees. */
const starts = new WeakMap<Event, boolean>()
/** Events a preview has already applied, so a second listener never applies them again. */
const handled = new WeakSet<Event>()

/** Whether this event starts a new gesture; a new gesture has no owner until one claims it. */
export function startsGesture(event: WheelEvent): boolean {
  const known = starts.get(event)
  if (known !== undefined) {
    return known
  }
  const gap = event.timeStamp - lastTime
  // A still event, such as a trackpad's phase marker, neither starts nor extends a gesture, but
  // one after the gesture has ended leaves it with no owner.
  if (event.deltaX === 0 && event.deltaY === 0) {
    if (gap < 0 || gap >= GESTURE_GAP_MS) {
      owner = null
    }
    starts.set(event, false)
    return false
  }
  const isNew = gap < 0 || gap >= GESTURE_GAP_MS || event.ctrlKey !== lastCtrl
  lastTime = event.timeStamp
  lastCtrl = event.ctrlKey
  if (isNew) {
    owner = null
  }
  starts.set(event, isNew)
  return isNew
}

export function claimGesture(claimant: object) {
  owner = claimant
}

export function ownsGesture(claimant: object): boolean {
  return owner === claimant
}

export function markHandled(event: Event) {
  handled.add(event)
}

export function wasHandled(event: Event): boolean {
  return handled.has(event)
}

function trackWheel(event: WheelEvent) {
  startsGesture(event)
}

/** Follows every wheel event in the window, so a gesture that began elsewhere is known as such. */
export function watchWheelGestures(): () => void {
  if (watchers === 0) {
    addEventListener('wheel', trackWheel, { passive: true })
  }
  watchers += 1
  return () => {
    watchers -= 1
    if (watchers === 0) {
      removeEventListener('wheel', trackWheel)
    }
  }
}
