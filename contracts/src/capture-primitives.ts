import { Type, type TProperties, type TSchema } from '@sinclair/typebox'
import { Id, PositivePk } from './scalars.ts'

/** Shared capture schema building blocks, kept separate so capture modules avoid import cycles. */
export const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

export const label = Type.String({ minLength: 1, maxLength: 256 })
/** A capture note's length limit, in characters as JSON Schema counts them (code points). */
export const CAPTURE_NOTE_MAX_CHARACTERS = 8192
export const note = Type.String({ maxLength: CAPTURE_NOTE_MAX_CHARACTERS })
export const CaptureRef = object({
  observation_id: Id,
  target_context_id: Id,
  model: Type.Union([Type.Literal('part'), Type.Literal('location')]),
  pk: PositivePk,
})

export const selection = <T extends TSchema>(value: T) =>
  Type.Union([
    object({ mode: Type.Literal('unset') }),
    object({ mode: Type.Literal('unknown') }),
    object({ mode: Type.Literal('clear') }),
    object({ mode: Type.Literal('set'), value }),
  ])

export const inheritable = <T extends TSchema>(value: T) =>
  Type.Union([...selection(value).anyOf, object({ mode: Type.Literal('inherit') })])

export const calendarDate = Type.String({
  pattern: '^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}(?![\\s\\S])',
})
export const captureTags = Type.Array(
  Type.String({ minLength: 1, maxLength: 100, pattern: '[^\\s]' }),
  { maxItems: 32, uniqueItems: true },
)

/**
 * Native tag names are case-insensitive; only unambiguous all-ASCII names are folded, so `É` and
 * `é` stay distinct. Shared by the inventory adapter and Review's tag deduplication.
 */
export function tagKey(value: string) {
  return /^[\x20-\x7e]+$/.test(value) ? value.toLowerCase() : value
}

/**
 * One key for the names InvenTree takes as one tag. It matches a name in any case, comparing in
 * upper case, so the micro sign matches Greek mu, and answers with the spelling it already had.
 */
export const inventreeTagKey = (name: string) =>
  Array.from(name, (character) => {
    const upper = character.toUpperCase()
    // PostgreSQL's `upper` gives one character for each, so `ß` is not `SS`. Lower case pairs the
    // few letters whose capital is one character there and several here.
    return Array.from(upper).length === 1 ? upper : character.toLowerCase()
  }).join('')

/** The first tag that an earlier one already names, as InvenTree compares them, by its place. */
export function repeatedTag(names: readonly string[]) {
  const keys = names.map(inventreeTagKey)
  const at = keys.findIndex((key, index) => keys.indexOf(key) < index)
  return at < 0 ? undefined : at
}
