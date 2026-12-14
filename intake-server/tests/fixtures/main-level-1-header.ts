/**
 * How a level-1 browser build (`b1e350ea`, the last `origin/main` at read level 1) classifies the
 * header's work items (`/header-work`): its `frontend/src/header/workSegments.ts` `jobState` and
 * `segmentSteps` and the uncounted stage's `retainedState`, copied verbatim with their types reduced
 * to strings. Its state map (`RETAINED`, `workState`) is the same as level 2's.
 */
import { workState } from './main-level-2-classifier.ts'

type HeaderItem = {
  kind: string
  state: string
  occupies_lane?: boolean
  steps: { state: string }[]
}

/** A Processing job's state, counting a held slot as working. */
export function jobState(item: HeaderItem) {
  return workState(item.state, { occupiesLane: item.kind === 'processing' && item.occupies_lane })
}

/** Each step's state, as `segmentSteps` and `retainedState` read it. */
export function stepStates(item: HeaderItem) {
  return item.steps.map((step) => workState(step.state))
}
