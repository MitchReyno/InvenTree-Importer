import { useSyncExternalStore } from 'react'
import type { FieldQuestionDto } from '@invimport/contracts'
import type { IdentityAnswer } from './identity-answer'

/** An identity answer whose Part start was refused after its new manufacturer was saved. */
export type RefusedAnswer = {
  /** The question as the operator answered it. */
  answering: Pick<FieldQuestionDto, 'basis' | 'identity'> & { categoryId?: string }
  draft: Required<IdentityAnswer>
}

/**
 * Kept outside the form: Processing reloads on the first save, so the form that sent the second
 * is gone when its refusal arrives. The form mounted then takes the answer from here.
 */
const refused = new Map<string, RefusedAnswer>()
const listeners = new Set<() => void>()

const changed = () => listeners.forEach((listener) => listener())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const refusedKey = (batchId: string, lotId: string | undefined) => `${batchId}:${lotId}`

export function keepRefused(key: string, answer: RefusedAnswer) {
  refused.set(key, answer)
  changed()
}

/** Drops the answers whose key starts with `prefix`, once saved or discarded. */
export function forgetRefused(prefix: string) {
  const keys = [...refused.keys()].filter((key) => key.startsWith(prefix))
  if (keys.length) {
    keys.forEach((key) => refused.delete(key))
    changed()
  }
}

export const useRefusedAnswer = (key: string) =>
  useSyncExternalStore(subscribe, () => refused.get(key))

/** The batch's lots with a refused answer, which stay on screen until it is settled. */
export function useRefusedLots(batchId: string): ReadonlySet<string> {
  const prefix = refusedKey(batchId, '')
  // Joined, so the snapshot is equal until the lots change.
  const lots = useSyncExternalStore(subscribe, () =>
    [...refused.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .join(' '),
  )
  return new Set(lots.split(' '))
}
