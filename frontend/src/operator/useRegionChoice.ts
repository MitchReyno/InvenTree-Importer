import { useState } from 'react'
import type { CaptureEvidenceObservationDto } from '@invimport/contracts'

type Observation = Pick<CaptureEvidenceObservationDto, 'id' | 'status' | 'lot_id' | 'same_item_as'>

/**
 * Where a region is: its lot, and the regions marked the same item as it. A move or a same-item
 * mark replaces these, so it is only sent while they are what the operator chose it on.
 */
export function regionPlace(observations: readonly Observation[], id: string) {
  const region = observations.find((item) => item.id === id && item.status === 'active')
  if (!region) {
    return 'gone'
  }
  const root = region.same_item_as ?? region.id
  const group = observations.filter(
    (item) => item.status === 'active' && (item.id === root || item.same_item_as === root),
  )
  return JSON.stringify([region.lot_id ?? null, root, ...group.map((item) => item.id).sort()])
}

/** Said where a dropped choice was made. */
export const regionChanged = (name: string) => `${name} changed after you chose. Choose again.`

interface Held {
  value: string
  place: string
  sending: boolean
}

/**
 * A choice that holds only while the regions it is about stay where they were when it was made.
 * `placeOf` must read the batch whose revision the command is sent at: the server refuses any other
 * revision, so nothing can change between this check and the save.
 */
export function useRegionChoice(placeOf: (value: string) => string) {
  const [held, setHeld] = useState<Held | null>(null)
  const kept = held !== null && held.place === placeOf(held.value)

  return {
    value: kept ? held.value : '',
    /** The choice a change dropped, or ''. The operator's own command changes the place too. */
    dropped: held !== null && !kept && !held.sending ? held.value : '',
    choose: (value: string) =>
      setHeld(value ? { value, place: placeOf(value), sending: false } : null),
    /** Sends the choice. A command that gives false wasn't saved, and keeps it. */
    async send(command: () => Promise<unknown>) {
      setHeld((now) => now && { ...now, sending: true })
      const saved = await command()
      setHeld((now) => (saved === false && now ? { ...now, sending: false } : null))
    },
  }
}
