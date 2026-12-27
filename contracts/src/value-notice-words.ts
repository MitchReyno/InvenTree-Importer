import type { CaptureSnapshotDto } from './capture.ts'
import { packagingText, STOCK_CONDITION_LABELS } from './capture-stock.ts'
import type { RecordValue, ValueField } from './value-in-force.ts'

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

const FIELD_WORDS: Record<ValueField, string> = {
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

/** A value of the record's form as an override shows it, by who gave it. */
export function overrideText(
  field: ValueField,
  value: RecordValue,
  given: 'agent' | 'operator',
  observations: CaptureSnapshotDto['observations'],
): string {
  if (typeof value === 'string') {
    return cut(plainText(value, field), MAX_VALUE_TEXT)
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
  const company = observations.find(
    (item) => item.model === 'company' && item.pk === value.company_pk,
  )
  return cut(company?.label ?? `company ${value.company_pk}`, MAX_VALUE_TEXT)
}

/** One override as its reason words it, both values as `overrideText` gives them. */
export interface OverrideWords {
  lot: string
  field: ValueField
  agent: string
  operator: string
}

function operatorDid(override: OverrideWords) {
  const what = `this lot's ${FIELD_WORDS[override.field]}`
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

/**
 * Why a session is told its values were replaced, ending with how it may respond. A list too long
 * for the reason names what fits and counts the rest; the item's changes hold every one.
 */
export function overrideReason(overrides: readonly OverrideWords[]): string {
  if (overrides.length === 1) {
    return oneReason(overrides[0])
  }
  const head = `The operator replaced ${overrides.length} of your values: `
  const tail = `. Their values stand. Check anything else of yours that rested on the replaced values, and publish a field again only with new evidence that conflicts. ${RESPONSE_GUIDANCE}`

  const more = (count: number) => (count > 0 ? `; and ${count} more` : '')

  const room = MAX_REASON - [...head, ...tail, ...more(overrides.length)].length
  const listed: string[] = []
  let used = 0
  for (const override of overrides) {
    const [lot, agent, operator] = [override.lot, override.agent, override.operator].map((text) =>
      cut(text, MAX_QUOTED),
    )
    const entry = `${lot} ${FIELD_WORDS[override.field]} ${agent} to ${operator}`
    used += [...entry].length + 2
    if (used > room) {
      break
    }
    listed.push(entry)
  }
  return `${head}${listed.join('; ')}${more(overrides.length - listed.length)}${tail}`
}
