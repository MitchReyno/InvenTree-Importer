import { useSyncExternalStore } from 'react'
import type { FieldQuestionDto } from '@invimport/contracts'
import type { IdentityAnswer } from './identity-answer'

/** What the operator is answering an identity question with. */
export type OpenAnswer = {
  /** The question as they opened it. */
  answering: Pick<FieldQuestionDto, 'basis' | 'identity'> & { categoryId?: string }
  /** What they gave over the values it opened with. */
  edits: Partial<Required<IdentityAnswer>>
  /** They gave a manufacturer, so an MPN no longer brings its own. */
  makerSet: boolean
}

/** An answer from its first Confirm until it is saved or discarded. */
export type SentAnswer = OpenAnswer & { sending: boolean }

/**
 * Kept outside the form, which holds an answer only until it is sent: Processing reloads on each
 * save, and an answer can take two, so the form that sent one may be gone when it is refused.
 */
const sent = new Map<string, SentAnswer>()
const listeners = new Set<() => void>()

const changed = () => listeners.forEach((listener) => listener())

export const subscribeSentAnswers = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const sentKey = (batchId: string, lotId: string | undefined) => `${batchId}:${lotId}`

export function keepSent(key: string, answer: SentAnswer) {
  sent.set(key, answer)
  changed()
}

/** Reopens a refused answer for another try, unless it was discarded meanwhile. */
export function refuseSent(key: string) {
  const answer = sent.get(key)
  if (answer) {
    keepSent(key, { ...answer, sending: false })
  }
}

/** Drops the answers whose key starts with `prefix`, once saved or discarded. */
export function forgetSent(prefix: string) {
  const keys = [...sent.keys()].filter((key) => key.startsWith(prefix))
  if (keys.length) {
    keys.forEach((key) => sent.delete(key))
    changed()
  }
}

/** Whether any answer is still being sent, or was refused and not yet discarded. */
export const hasSentAnswers = () => sent.size > 0

export const useSentAnswer = (key: string) =>
  useSyncExternalStore(subscribeSentAnswers, () => sent.get(key))

/** The batch's lots with a sent answer, which stay on screen until it is saved or discarded. */
export function useSentLots(batchId: string): ReadonlySet<string> {
  const prefix = sentKey(batchId, '')
  // Joined, so the snapshot is equal until the lots change.
  const lots = useSyncExternalStore(subscribeSentAnswers, () =>
    [...sent.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length))
      .join(' '),
  )
  return new Set(lots.split(' '))
}
