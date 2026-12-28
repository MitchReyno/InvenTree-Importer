import type { CaptureSnapshotDto } from './capture.ts'
import { lotStockSelections, stockDefaults } from './capture-stock.ts'
import type { LotField } from './lot-fields.ts'
import type { ExamineFactsV1Dto, LOT_VALUE_FIELDS, RELIED_VALUE_FIELDS } from './processing.ts'
import { heldQuantity, heldSelection, stockFactConfirm } from './records-stock.ts'
import { sha256Hex } from './sha256.ts'
import { keySortedJson } from './sources-summary.ts'

/** A lot value the operator may give in place of an agent's (design D2). */
export type ValueField = (typeof LOT_VALUE_FIELDS)[number]
/** A lot value an output relies on by reference (design D4). */
export type ReliedField = (typeof RELIED_VALUE_FIELDS)[number]

/** "Cleared" and "unknown" are values; an agent's "could not determine" is unknown. */
export type ValueState = { cleared: true } | { unknown: true }
/** A manufacturer as `set_mpn` names it: a catalogue company, or a name it drafts. */
export type ManufacturerValue = { company_pk: string } | { name: string }
/**
 * A value in its record's form: a quantity, MPN, date code or condition as text, a packaging
 * object, a manufacturer, or a state.
 */
export type RecordValue = string | { kind: string; seal?: string } | ManufacturerValue | ValueState

export type OverrideVia = 'edit' | 'answer' | 'match'

/**
 * What the operator gave the field (BI-071's rule 1), in the record's form. A new-Part Match
 * decision gives no MPN or manufacturer, so the agent's value stays in force.
 */
export type OperatorValue =
  { via: OverrideVia; value: RecordValue } | { via: 'match'; decision: 'new_part' }

export interface ValueInForce {
  field: ValueField
  /** Null when neither the operator nor an agent has given it. */
  value: RecordValue | null
  from:
    | { kind: 'operator'; via: OverrideVia }
    | { kind: 'agent'; step: LotField['step']; proposal_id: string }
    | null
}

/** What of an agent's field the value in force is read from. */
export type AgentGiven = Pick<LotField, 'key' | 'step' | 'proposal_id' | 'determined' | 'value'>

export interface ValueInput {
  field: ValueField
  /** The field `lotFields` selected, keyed by the field's own name; none when it has none. */
  agent: AgentGiven | undefined
  operator: OperatorValue | undefined
}

const IDENTITY_FIELDS: readonly ValueField[] = ['mpn', 'manufacturer']

/** The coarse field a notice about the value names: its identity, or the facts' `quantity`. */
export function coarseField(field: ValueField): 'identity' | 'quantity' {
  return IDENTITY_FIELDS.includes(field) ? 'identity' : 'quantity'
}

/** A stock fact's value as its Keep confirms it, or as the agent gave it when Keep can't. */
function keptFact(field: 'packaging' | 'date_code' | 'condition', value: unknown): RecordValue {
  const confirm = stockFactConfirm(field, value)?.confirm
  if (confirm && 'packaging' in confirm && confirm.packaging?.mode === 'set') {
    return confirm.packaging.value
  }
  if (confirm && 'batch' in confirm && confirm.batch?.mode === 'set') {
    return confirm.batch.value
  }
  if (confirm && 'condition' in confirm && confirm.condition?.mode === 'set') {
    return confirm.condition.value
  }
  return value as RecordValue
}

/**
 * The agent's selected value in the record's form, as the field's Keep option would send it. A
 * manufacturer stays the name the agent wrote: the company it resolves to depends on which are
 * observed, and would change under the same published value.
 */
function agentValue(input: ValueInput, agent: AgentGiven): RecordValue {
  if (!agent.determined) {
    return { unknown: true }
  }
  const { field } = input
  if (field === 'packaging' || field === 'date_code' || field === 'condition') {
    return keptFact(field, agent.value)
  }
  if (field === 'manufacturer') {
    return typeof agent.value === 'string'
      ? { name: agent.value.trim() }
      : (agent.value as ManufacturerValue)
  }
  return agent.value as string
}

/** The selected agent field, refusing one placed under another key (a shown-only choice). */
function selected(input: ValueInput) {
  if (input.agent && input.agent.key !== input.field) {
    throw new Error('value_field_mismatch')
  }
  return input.agent
}

/**
 * The value in force for one of a lot's fields: the operator's when they gave it, otherwise the
 * agent's selected value whatever its outcome, otherwise none (design D1).
 */
export function valueInForce(input: ValueInput): ValueInForce {
  const agent = selected(input)
  const { field, operator } = input
  if (operator && 'value' in operator) {
    return { field, value: operator.value, from: { kind: 'operator', via: operator.via } }
  }
  if (agent) {
    return {
      field,
      value: agentValue(input, agent),
      from: { kind: 'agent', step: agent.step, proposal_id: agent.proposal_id },
    }
  }
  return { field, value: null, from: null }
}

/**
 * The reference an output names for a value it used. It leaves out who gave the value, so the
 * same value republished, or confirmed by the operator, keeps it.
 */
export function valueRef(lotId: string, field: ReliedField, value: RecordValue | null): string {
  return sha256Hex(keySortedJson({ lot_id: lotId, field, value }))
}

/** The digest of an override's two values, which tells it once. */
export function overridePair(agent: RecordValue, operator: RecordValue): string {
  return sha256Hex(keySortedJson({ agent, operator }))
}

/**
 * An override (design D1): the operator gave the field, the model has an agent value for it, and
 * the two differ in their record form. Keeping or confirming the agent's value is none. Two
 * spellings of one part number or company differ here: the caller decides whether they agree.
 */
export function valueOverride(
  input: ValueInput,
): { agent: RecordValue; operator: RecordValue; pair: string } | null {
  const agent = selected(input)
  const { operator } = input
  if (!agent || !operator || !('value' in operator)) {
    return null
  }
  const given = agentValue(input, agent)
  if (keySortedJson(given) === keySortedJson(operator.value)) {
    return null
  }
  return { agent: given, operator: operator.value, pair: overridePair(given, operator.value) }
}

/**
 * The operator's quantity for the lot. One left unset is not given: the editors offer it as
 * "Not selected", beside "Explicitly clear", though the field model counts it as given.
 */
function givenQuantity(capture: CaptureSnapshotDto, lot: CaptureSnapshotDto['lots'][number]) {
  return lot.quantity.mode === 'unset' ? undefined : given(heldQuantity(capture, lot))
}

/** A held selection in the record's form. */
function given(held: ReturnType<typeof heldSelection>): RecordValue | undefined {
  return held && 'value' in held ? (held.value as RecordValue) : held
}

/**
 * The operator's stock detail. An unknown one is not given: no editor offers it, and merging lots
 * that disagree leaves it for the operator to settle.
 */
function givenDetail(held: ReturnType<typeof heldSelection>): RecordValue | undefined {
  return held && 'unknown' in held ? undefined : given(held)
}

/**
 * The operator's value for one of a lot's four facts, read from Capture as BI-071's rule 1 reads
 * whether they gave it; `via` says how the write that set it came. Undefined when not given.
 */
export function operatorFactValue(
  capture: CaptureSnapshotDto,
  lotId: string,
  field: ReliedField,
  via: Exclude<OverrideVia, 'match'> = 'edit',
): OperatorValue | undefined {
  const lot = capture.lots.find((item) => item.id === lotId)
  if (!lot) {
    return undefined
  }
  const own = lotStockSelections(capture.stock, lotId)
  const defaults = stockDefaults(capture.stock)
  const values = {
    quantity: () => givenQuantity(capture, lot),
    packaging: () => givenDetail(heldSelection(own.packaging, defaults.packaging)),
    date_code: () => givenDetail(heldSelection(own.batch, defaults.batch)),
    condition: () => givenDetail(heldSelection(own.condition, undefined)),
  }
  const value = values[field]()
  return value === undefined ? undefined : { via, value }
}

/**
 * What a facts record gives for one of the lot's facts, whether or not Review uses it now: Review
 * withdraws a quantity whose lot was counted again since, and drops a stale record, but the value
 * stands until the lead publishes another. A value no record can hold is none, as in `lotFields`.
 */
export function givenFact(
  proposalId: string,
  facts: ExamineFactsV1Dto,
  field: ReliedField,
): AgentGiven | undefined {
  const fact = facts[field]
  if (!fact) {
    return undefined
  }
  const from = { key: field, step: 'examine' as const, proposal_id: proposalId }
  if ('determined' in fact) {
    return { ...from, determined: false, value: null }
  }
  if (field !== 'quantity' && stockFactConfirm(field, fact.value) === null) {
    return undefined
  }
  return { ...from, determined: true, value: fact.value }
}
