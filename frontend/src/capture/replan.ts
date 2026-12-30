import { hashKey } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import type { CaptureEditDto } from '@invimport/contracts'
import type { Replan, Snapshot } from './types'

/** What an edit replaces, by the name the operator knows each part by. */
export type Replaced = Record<string, unknown>

const GONE = 'What you edited is no longer in the batch. Discard your changes to see what is.'

/** Whether two values are saved the same, whatever order their keys are in. */
export const same = (left: unknown, right: unknown) =>
  hashKey([left ?? null]) === hashKey([right ?? null])

/** An observation still in use: one replaced or removed takes no correction. */
export function activeObservation(batch: Pick<Snapshot, 'evidence_observations'>, id: string) {
  return batch.evidence_observations.find((item) => item.id === id && item.status === 'active')
}

/**
 * Plans an edit again on a newer batch while everything it replaces is as the operator saw it.
 * When something isn't, they are told what, and their next save replaces it. `dirty` is whether
 * there is a draft: what one was told says nothing of the next.
 */
export function useReplan(dirty: boolean) {
  const told = useRef<{ over: Replaced; now: Replaced } | null>(null)
  useEffect(() => {
    if (!dirty) {
      told.current = null
    }
  }, [dirty])

  return (
      over: Replaced,
      /** The same values in the newer batch; null when what was edited is gone. */
      read: (latest: Snapshot) => Replaced | null,
      change: (latest: Snapshot) => CaptureEditDto['change'],
    ): Replan =>
    (latest) => {
      const now = read(latest)
      if (!now) {
        return { problem: GONE }
      }
      // What was told of other fields says nothing of these.
      const known = told.current && same(told.current.over, over) ? told.current.now : over
      const moved = Object.keys(over).filter(
        (name) => !same(now[name], over[name]) && !same(now[name], known[name]),
      )
      if (moved.length) {
        told.current = { over, now }
        return {
          problem: `The ${moved.join(' and ')} changed since you began editing. Save again to replace that, or discard your changes to see it.`,
        }
      }
      try {
        return { change: change(latest) }
      } catch (error) {
        // The newer batch lacks a record the edit names, which the thrown message says.
        return { problem: error instanceof Error ? error.message : GONE }
      }
    }
}
