import { canonical } from './json.ts'

/**
 * How a value is saved when somebody else may have changed it since. A form keeps the saved value
 * its own was taken from, a save names both, and the server refuses it once what is saved is
 * neither. Nothing here knows what the values are; a caller whose value has parts gives `same`.
 */
export type ReplacedValue<Value> = {
  /** The saved value this was taken from. */
  base: Value
  value: Value
}

export type SameValue<Value> = (left: Value, right: Value) => boolean

/**
 * Compares what two values hold: field order doesn't count, text has to match exactly, and numbers
 * are text. Both ends use the same one, or the server would refuse what the form takes for the same.
 */
export const sameSaved = (left: unknown, right: unknown) => canonical(left) === canonical(right)

/** Whether a save may be made over `saved`: it is what the save replaces, or what it makes it. */
export const mayReplace = <Value>(
  saved: Value,
  { base, value }: ReplacedValue<Value>,
  same: SameValue<Value> = sameSaved,
) => same(saved, base) || same(saved, value)

/**
 * How a form's value stands against what is saved now. A form whose own save isn't answered yet
 * settles that first, because this can't tell it from somebody else's.
 * - `untouched`: not changed here, so it follows what is saved.
 * - `agreed`: saved as it is here, so that is now what it was taken from.
 * - `edited`: changed only here, so it stays and can be saved.
 * - `clash`: changed on both sides, so only somebody who sees both may replace what is saved.
 */
export type ValueStanding = 'untouched' | 'agreed' | 'edited' | 'clash'

type Comparison<Value> = {
  /** No looser than the server's comparison, which would refuse what this calls `edited`. */
  same?: SameValue<Value>
  /**
   * A change the value doesn't show yet, such as a file still uploading for it. It is never
   * `untouched`, and it stays unsaved whatever this gives.
   */
  pending?: boolean
}

export function valueStanding<Value>(
  held: ReplacedValue<Value>,
  saved: Value,
  { same = sameSaved, pending = false }: Comparison<Value> = {},
): ValueStanding {
  if (!pending && same(held.value, held.base)) {
    return 'untouched'
  }
  if (same(held.value, saved)) {
    return 'agreed'
  }
  return mayReplace(saved, held, same) ? 'edited' : 'clash'
}

/** Leave to replace one saved value with one exact draft. */
export type ReplacePermission<Value> = {
  draft: Value
  /** What the draft was taken from before, which it is compared with again once this ends. */
  before: Value
}

/**
 * What a form's value now makes of a permission, which is for its own draft and no other.
 * - `lasts`: still that draft, whether or not a change is on its way.
 * - `put back`: as it was before, with nothing on its way, so it follows what is saved.
 * - `ended`: anything else, so it is compared with `before` again.
 */
export function permissionStanding<Value>(
  value: Value,
  { draft, before }: ReplacePermission<Value>,
  { same = sameSaved, pending = false }: Comparison<Value> = {},
): 'lasts' | 'put back' | 'ended' {
  // Asked first: a permission given for a change on its way can have these two equal.
  if (!pending && same(value, before)) {
    return 'put back'
  }
  return same(value, draft) ? 'lasts' : 'ended'
}
