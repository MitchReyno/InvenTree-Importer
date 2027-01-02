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
