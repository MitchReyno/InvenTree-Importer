import { sameValue } from '@invimport/contracts'

/** An operator's unsaved value for one field, and what they had seen saved when they made it. */
export interface FieldDraft<T> {
  value: T
  /** The saved value the draft was made from, or was since kept over. */
  base: T
  /** The value this editor last sent, whose answer may have been lost. */
  sent?: T
  /** What was saved when the draft was accepted, until the saved value catches up. */
  acceptedOver?: { saved: T }
}

/**
 * The draft once the field holds `saved`; null when it follows the saved value again. A saved
 * value the operator put there themselves, by an answer that was lost or by typing the same, is no
 * one else's change, so the draft is then made from it.
 */
export function settleDraft<T>(
  draft: FieldDraft<T> | null,
  saved: T,
  normalize: (value: T) => T = (value) => value,
): FieldDraft<T> | null {
  if (!draft || sameValue(draft.value, saved)) {
    return null
  }
  // TODO(#1426): a value put back before this read looks like one that hasn't caught up.
  if (draft.acceptedOver && !sameValue(draft.acceptedOver.saved, saved)) {
    return null
  }
  const own =
    sameValue(normalize(draft.value), saved) ||
    (draft.sent !== undefined && sameValue(draft.sent, saved))
  return own && !sameValue(draft.base, saved) ? { ...draft, base: saved } : draft
}

/**
 * What a draft may still have sent, once a save of `sent` ended as `result`: null means its answer
 * was lost, so it may have landed. False applied nothing, so only what was sent `before` may have.
 */
export function sentAfter<T>(result: unknown, sent: T, before: T | undefined): T | undefined {
  if (result === null) {
    return sent
  }
  return result === false && before !== undefined && !sameValue(before, sent) ? before : undefined
}

/** Whether the field holds a value the operator has not seen, so nothing may be saved over it. */
export function savedUnseen<T>(draft: FieldDraft<T> | null, saved: T) {
  return draft !== null && !sameValue(draft.base, saved)
}

/** The draft holding `value`, made from what the last one was, or from the value saved now. */
export function editFieldDraft<T>(
  draft: FieldDraft<T> | null,
  value: T,
  saved: T,
): FieldDraft<T> | null {
  if (sameValue(value, saved)) {
    return null
  }
  return {
    value,
    base: draft ? draft.base : saved,
    ...(draft?.sent === undefined ? {} : { sent: draft.sent }),
  }
}

/** "Keep mine": the draft, over the value saved now, which the operator has been shown. */
export function keepFieldDraft<T>(draft: FieldDraft<T> | null, saved: T): FieldDraft<T> | null {
  return draft && { value: draft.value, base: saved }
}
