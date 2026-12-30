import type { AgentDecisionSettingsDto } from './agents.ts'
import {
  lotFields,
  type LotField,
  type LotFieldsInput,
  type NotImportableReason,
} from './lot-fields.ts'

/**
 * How a value is used: accepted and provisional fill their field (provisional marked
 * unconfirmed); held fills nothing and waits for an answer; shown is displayed but not imported,
 * held or provisional; blank has nothing to show.
 */
export type ValueUse = 'accepted' | 'provisional' | 'held' | 'shown' | 'blank'

/** Why a value is provisional: each rule 5 reason that applies. */
export type ProvisionalReason = NotImportableReason | 'low' | 'medium' | 'conflict' | 'no_sources'

export interface ValueOutcome {
  used: ValueUse
  /** The operator's value (rule 1) or the agent's. */
  from: 'operator' | 'agent'
  /** For a provisional value, every reason that applies, in rule order. */
  reasons: ProvisionalReason[]
  /** Whether the field has a question: it asks, is Low or undetermined, and the operator hasn't given it. */
  asked: boolean
  /** What a held value holds: later stages (Research and Images) for an identity, and approval. */
  holds?: { stages: boolean; approval: true }
}

const IDENTITY = new Set(['mpn', 'manufacturer'])

/** MPN and manufacturer always matter; the operator marks which optional fields do. */
export function important(field: LotField, settings: AgentDecisionSettingsDto) {
  if (IDENTITY.has(field.field)) {
    return true
  }
  return (settings.important_fields as readonly string[]).includes(field.field)
}

function used(field: LotField, settings: AgentDecisionSettingsDto): Omit<ValueOutcome, 'asked'> {
  const agent = { from: 'agent' as const, reasons: [] }
  if (field.operator) {
    return { used: 'accepted', from: 'operator', reasons: [] }
  }
  if (field.shownOnly) {
    return { ...agent, used: field.value === null || field.text === '' ? 'blank' : 'shown' }
  }
  const matters = important(field, settings)
  const holds = { stages: IDENTITY.has(field.field), approval: true as const }
  if (!field.determined) {
    return matters ? { ...agent, used: 'held', holds } : { ...agent, used: 'blank' }
  }
  const lowHeld = settings.low_confidence === 'holding' && field.asks && matters
  if (field.confidence === 'low' && lowHeld) {
    return { ...agent, used: 'held', holds }
  }
  const reasons: ProvisionalReason[] = [...field.notImportable]
  if (field.confidence === 'low' || field.confidence === 'medium') {
    reasons.push(field.confidence)
  }
  if (field.conflict) {
    reasons.push('conflict')
  }
  // No level means the output that gave the value isn't in the read, so nothing vouches for it.
  if (!field.confidence || (field.confidence === 'high' && field.sources === 0 && matters)) {
    reasons.push('no_sources')
  }
  return reasons.length
    ? { ...agent, used: 'provisional', reasons }
    : { ...agent, used: 'accepted' }
}

/**
 * What happens to one agent value: how it is used, by the first rule that applies (design D1),
 * and, independently, whether its field is asked about. Worked out from the current field and
 * settings each time; never stored.
 */
export function valueOutcome(field: LotField, settings: AgentDecisionSettingsDto): ValueOutcome {
  const doubtful = !field.determined || field.confidence === 'low'
  return {
    ...used(field, settings),
    asked: field.asks && doubtful && !field.operator,
  }
}

export interface FieldOutcome {
  field: LotField
  outcome: ValueOutcome
}

/** Each of the lot's fields with its outcome: the one rule Review's records and preparation share. */
export function lotOutcomes(
  input: LotFieldsInput,
  lotId: string,
  settings: AgentDecisionSettingsDto,
): FieldOutcome[] {
  return lotFields(input, lotId).map((field) => ({ field, outcome: valueOutcome(field, settings) }))
}
