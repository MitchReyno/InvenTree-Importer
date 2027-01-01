import { packagingText, STOCK_CONDITION_LABELS } from './capture-stock.ts'
import type { RecordValue, ReliedField, ValueField } from './value-in-force.ts'

/** How a told session may answer back; the last sentence of every value notice's reason. */
export const RESPONSE_GUIDANCE =
  "If the change needs the operator's decision, ask, marking the question as blocking approval when it must be settled first; use flag to suggest other changes or to flag a problem it causes elsewhere in the lot."

/** The most characters a revision's value and reason hold. */
const MAX_VALUE_TEXT = 512
const MAX_REASON = 2048
/** The most characters of one value or lot label a reason quotes; the change has the whole value. */
const MAX_QUOTED = 80

const CLEARED = 'cleared'
const MARKED_UNKNOWN = 'marked unknown'
const NOT_DETERMINED = 'not determined'

/** Each value's name in a sentence. */
export const VALUE_FIELD_WORDS: Readonly<Record<ValueField, string>> = {
  quantity: 'quantity',
  packaging: 'packaging',
  date_code: 'date code',
  condition: 'condition',
  mpn: 'MPN',
  manufacturer: 'manufacturer',
}

function cut(text: string, most: number) {
  const points = [...text]
  return points.length > most ? `${points.slice(0, most - 1).join('')}…` : text
}

function plainText(value: string, field: ValueField) {
  return field === 'condition' && Object.hasOwn(STOCK_CONDITION_LABELS, value)
    ? STOCK_CONDITION_LABELS[value as keyof typeof STOCK_CONDITION_LABELS]
    : value
}

/**
 * A value of the record's form as an override shows it, by who gave it. `company` names a
 * manufacturer given as a catalogue company.
 */
export function overrideText(
  field: ValueField,
  value: RecordValue,
  given: 'agent' | 'operator',
  company?: string,
): string {
  if (typeof value === 'string') {
    // An agent reads back what it wrote; a condition's label is the operator's choice.
    return cut(given === 'agent' ? value.trim() : plainText(value, field), MAX_VALUE_TEXT)
  }
  if ('cleared' in value) {
    return CLEARED
  }
  if ('unknown' in value) {
    return given === 'operator' ? MARKED_UNKNOWN : NOT_DETERMINED
  }
  if ('kind' in value) {
    return cut(packagingText(value as Parameters<typeof packagingText>[0]), MAX_VALUE_TEXT)
  }
  if ('name' in value) {
    return cut(value.name, MAX_VALUE_TEXT)
  }
  return cut(company || `company ${value.company_pk}`, MAX_VALUE_TEXT)
}

/** A value in force as a `value` notice shows it, by who gave it; null when nobody has. */
export function valueText(
  field: ReliedField,
  value: RecordValue | null,
  given: 'agent' | 'operator' | undefined,
): string | null {
  if (value === null) {
    return null
  }
  const undetermined = typeof value === 'object' && 'unknown' in value && given === 'agent'
  return undetermined ? NOT_DETERMINED : overrideText(field, value, 'operator')
}

/** One override as its reason words it, both values as `overrideText` gives them. */
export interface OverrideWords {
  lot: string
  field: ValueField
  agent: string
  operator: string
}

function operatorDid(override: OverrideWords) {
  const what = `this lot's ${VALUE_FIELD_WORDS[override.field]}`
  if (override.operator === CLEARED) {
    return `The operator cleared ${what}`
  }
  if (override.operator === MARKED_UNKNOWN) {
    return `The operator marked ${what} as unknown`
  }
  return `The operator set ${what} to ${cut(override.operator, MAX_QUOTED)}`
}

function oneReason(override: OverrideWords) {
  const undetermined = override.agent === NOT_DETERMINED
  const agent = cut(override.agent, MAX_QUOTED)
  const gave = undetermined ? 'you could not determine it' : `you gave ${agent}`
  const rested = undetermined ? 'it being undetermined' : agent
  return `${operatorDid(override)}; ${gave}. Their value stands. Check anything else of yours that rested on ${rested}, and publish the field again only with new evidence that conflicts. ${RESPONSE_GUIDANCE}`
}

/** The entries that fit a reason between its start and end, and how many more there are. */
function listed(head: string, entries: readonly string[], tail: string) {
  const more = (count: number) => (count > 0 ? `; and ${count} more` : '')

  const room = MAX_REASON - [...head, ...tail, ...more(entries.length)].length
  const fitting: string[] = []
  let used = 0
  for (const entry of entries) {
    used += [...entry].length + 2
    if (used > room) {
      break
    }
    fitting.push(entry)
  }
  return `${head}${fitting.join('; ')}${more(entries.length - fitting.length)}${tail}`
}

/**
 * Why a session is told its values were replaced, ending with how it may respond. A list too long
 * for the reason names what fits and counts the rest; the item's changes hold every one.
 */
export function overrideReason(overrides: readonly OverrideWords[]): string {
  if (overrides.length === 1) {
    return oneReason(overrides[0])
  }
  const entries = overrides.map((override) => {
    const [lot, agent, operator] = [override.lot, override.agent, override.operator].map((text) =>
      cut(text, MAX_QUOTED),
    )
    return `${lot} ${VALUE_FIELD_WORDS[override.field]} ${agent} to ${operator}`
  })
  return listed(
    `The operator replaced ${overrides.length} of your values: `,
    entries,
    `. Their values stand. Check anything else of yours that rested on the replaced values, and publish a field again only with new evidence that conflicts. ${RESPONSE_GUIDANCE}`,
  )
}

/** One changed value as its reason words it, with the text `valueText` gives it. */
export interface ChangedValueWords {
  lot: string
  field: ReliedField
  to: string | null
}

const nowIs = ({ field, to }: ChangedValueWords) =>
  to === null
    ? `${VALUE_FIELD_WORDS[field]} no longer has a value`
    : `${VALUE_FIELD_WORDS[field]} is now ${cut(to, MAX_QUOTED)}`

/** Why a session is told that values its outputs used changed, ending with how it may respond. */
export function valueReason(values: readonly ChangedValueWords[]): string {
  const next = `, so your outputs that used the earlier value are stale. Publish them again from the new value, naming it in relies_on.values with the ref given here. ${RESPONSE_GUIDANCE}`
  if (values.length === 1) {
    return `This lot's ${nowIs(values[0])}${next}`
  }
  return listed(
    `${values.length} values your outputs used changed: `,
    values.map((value) => `${cut(value.lot, MAX_QUOTED)} ${nowIs(value)}`),
    next,
  )
}

/** Why a session is told when an output it only relied on went stale with a value it never named. */
export const RELIED_OUTPUT_STALE = `A lot's value changed, so an output yours relied on is stale, and so are yours that relied on it. Read your brief again and revise them. ${RESPONSE_GUIDANCE}`
