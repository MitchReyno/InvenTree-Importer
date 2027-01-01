import type { CaptureSnapshotDto } from '@invimport/contracts'
import { readingName } from './value-evidence'

type Observation = NonNullable<CaptureSnapshotDto['evidence_observations']>[number]

/** Each label as a name no other has: labels that repeat are all numbered, in order. */
export function distinctNames(labelled: readonly { id: string; label: string }[]) {
  const repeats = new Map<string, number>()
  for (const { label } of labelled) {
    repeats.set(label, (repeats.get(label) ?? 0) + 1)
  }

  const counts = new Map<string, number>()
  const taken = new Set(repeats.keys())
  const names = new Map<string, string>()
  for (const { id, label } of labelled) {
    let name = label
    if (repeats.get(label)! > 1) {
      let count = counts.get(label) ?? 0
      // A reading can itself end in a number, such as "M3 (2)".
      do {
        count += 1
        name = `${label} (${count})`
      } while (taken.has(name))
      counts.set(label, count)
    }
    taken.add(name)
    names.set(id, name)
  }
  return names
}

/**
 * A name per observation, from its reading, so each control naming one stays distinct. Built over
 * the whole batch so every list agrees.
 */
export function observationNames(observations: readonly Observation[]) {
  return distinctNames(
    observations.map((observation) => ({
      id: observation.id,
      label: readingName(observation.readings) || 'unread item',
    })),
  )
}
