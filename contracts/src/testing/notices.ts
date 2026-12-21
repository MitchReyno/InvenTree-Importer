import { Type, type TObject, type TSchema } from '@sinclair/typebox'
import {
  AgentDecisionSettings,
  DEFAULT_DECISION_SETTINGS,
  type AgentDecisionSettingsDto,
} from '../agents.ts'
import { BriefValuesEntry, type BriefValuesEntryDto } from '../brief.ts'
import { CaptureQuantity, type CaptureSnapshotDto } from '../capture.ts'
import { CapturePartSpec, ManufacturerDraftValue } from '../capture-catalogue.ts'
import {
  CaptureLotStock,
  STOCK_CONDITIONS,
  STOCK_CONDITION_LABELS,
  StockBatch,
  StockCondition,
  StockPackaging,
} from '../capture-stock.ts'
import type { LotField } from '../lot-fields.ts'
import {
  ExamineFactsV1,
  ExamineIdentityV2,
  LotValueField,
  RELIED_VALUE_FIELDS,
  ReliedValueField,
} from '../processing.ts'
import { heldQuantity, heldSelection, stockFactConfirm } from '../records-stock.ts'
import { Id, PositivePk, Quantity } from '../scalars.ts'
import {
  OverrideChange,
  ValueChange,
  type OverrideChangeDto,
  type ValueChangeDto,
} from '../sessions.ts'
import { valueOutcome, type ValueUse } from '../value-outcome.ts'
import {
  valueInForce,
  valueOverride,
  valueRef,
  type OperatorValue,
  type OverrideVia,
  type RecordValue,
  type ReliedField,
  type ValueField,
  type ValueInForce,
  type ValueInput,
} from '../value-in-force.ts'
import { checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'

const object = <T extends Parameters<typeof Type.Object>[0]>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

type Observations = CaptureSnapshotDto['observations']
type StockFact = 'packaging' | 'date_code' | 'condition'

function refused(label: string, path: string): never {
  throw new Error(`${label} refuses the built value: ${path}`)
}

const IDENTITY: readonly ValueField[] = ['mpn', 'manufacturer']
const STOCK_FACTS: readonly ValueField[] = ['packaging', 'date_code', 'condition']

const factValue = (field: 'quantity' | StockFact) =>
  (ExamineFactsV1.properties[field].anyOf[0] as TObject).properties.value

const candidate = ExamineIdentityV2.properties.candidates.items.properties

/** An agent's value as Examine's own schemas take it. */
const AGENT_VALUES: Record<ValueField, TSchema> = {
  mpn: candidate.mpn,
  manufacturer: candidate.manufacturer,
  quantity: factValue('quantity'),
  packaging: factValue('packaging'),
  date_code: factValue('date_code'),
  condition: factValue('condition'),
}

const states = [object({ cleared: Type.Literal(true) }), object({ unknown: Type.Literal(true) })]
const partMpn = (CapturePartSpec.properties.manufacturer.anyOf[1] as TObject).properties.mpn

/** An operator's value as Capture holds it, read into the record's form. */
const OPERATOR_VALUES: Record<ValueField, TSchema> = {
  mpn: partMpn,
  manufacturer: Type.Union([object({ company_pk: PositivePk }), ManufacturerDraftValue]),
  quantity: Type.Union([Quantity, ...states]),
  packaging: Type.Union([StockPackaging, ...states]),
  date_code: Type.Union([StockBatch, ...states]),
  condition: Type.Union([StockCondition, ...states]),
}

/** The Capture selection each of the four facts is given by. */
const OPERATOR_SELECTIONS: Record<ReliedField, TSchema> = {
  quantity: CaptureQuantity,
  packaging: CaptureLotStock.properties.packaging,
  date_code: CaptureLotStock.properties.batch,
  condition: CaptureLotStock.properties.condition,
}

/** Refuses an agent field `lotFields` could not place, so `agentValue` reads only real ones. */
function checkedAgent(label: string, field: ValueField, agent: LotField) {
  if (agent.key !== field || agent.field !== field) {
    refused(label, '/agent/key is not the field')
  }
  if (!agent.determined) {
    return agent.value === null ? agent : refused(label, '/agent/value is not null')
  }
  checkedPart(label, AGENT_VALUES[field], agent.value)
  // `lotFields` gives no field to a stock fact Review's Confirm drops.
  if (STOCK_FACTS.includes(field) && !stockFactConfirm(field as StockFact, agent.value)) {
    refused(label, `/agent/value is not a recordable ${field}`)
  }
  return agent
}

/** `OperatorValue`'s two shapes, closed, so a value and a decision cannot be mixed. */
const OperatorShape = Type.Union([
  object({
    via: Type.Union([Type.Literal('edit'), Type.Literal('answer'), Type.Literal('match')]),
    value: Type.Unknown(),
  }),
  object({ via: Type.Literal('match'), decision: Type.Literal('new_part') }),
])
/** A Match decision links a Part, whose manufacturer is a catalogue company. */
const MATCHED_MANUFACTURER = object({ company_pk: PositivePk })

/** Refuses an operator value Capture's readers could not give. */
function checkedOperator(label: string, field: ValueField, operator: OperatorValue) {
  checkedPart(label, OperatorShape, operator)
  if (operator.via === 'match' && !IDENTITY.includes(field)) {
    refused(label, `/operator/via: a Match decision gives no ${field}`)
  }
  if ('decision' in operator) {
    return operator
  }
  checkedPart(label, OPERATOR_VALUES[field], operator.value)
  if (operator.via === 'match' && field === 'manufacturer') {
    checkedPart(label, MATCHED_MANUFACTURER, operator.value)
  }
  return operator
}

/** A value input whose agent and operator sides are each a form the server could read. */
function checkedInput(label: string, input: ValueInput): ValueInput {
  if (input === null || typeof input !== 'object' || !Array.isArray(input.observations)) {
    refused(label, '/input is not a value input')
  }
  checkedPart(label, LotValueField, input.field)
  if (input.agent) {
    checkedAgent(label, input.field, input.agent)
  }
  if (input.operator) {
    checkedOperator(label, input.field, input.operator)
  }
  return input
}

/**
 * Examine's selected value for a field, placed as `lotFields` places it; leave `value` out for a
 * field Examine could not determine. Refused unless Examine's schemas take the value.
 */
export function agentField(field: ValueField, ...given: [value?: unknown]): LotField {
  checkedPart('AgentField', LotValueField, field)
  const determined = given.length > 0
  const value = determined ? given[0] : null
  if (determined) {
    checkedPart('AgentField', AGENT_VALUES[field], value)
  }
  const confirm =
    determined && STOCK_FACTS.includes(field) ? stockFactConfirm(field as StockFact, value) : null
  const agent: LotField = {
    key: field,
    field,
    step: 'examine',
    proposal_id: TEST_IDS.proposal,
    value,
    text: determined ? (confirm?.text ?? String(value)) : '',
    confidence: 'high',
    sources: determined ? 1 : 0,
    path: `${IDENTITY.includes(field) ? 'examine-identity/2' : 'examine-facts/1'}:${field}`,
    editable: determined,
    determined,
    conflict: false,
    alternatives: [],
    asks: true,
    operator: false,
    notImportable: [],
  }
  return checkedAgent('AgentField', field, agent)
}

/**
 * The operator's value for a field. For the four facts, `given` is the lot's Capture selection,
 * read as Capture's readers read it; for an identity, the record value itself.
 */
export function operatorValue(
  field: ValueField,
  given: unknown,
  via: OverrideVia = 'edit',
): OperatorValue {
  const label = 'OperatorValue'
  checkedPart(label, LotValueField, field)
  if (IDENTITY.includes(field)) {
    return checkedOperator(label, field, { via, value: given as RecordValue })
  }
  const relied = field as ReliedField
  const selection = checkedPart(label, OPERATOR_SELECTIONS[relied], given) as { mode: string }
  if (selection.mode === 'inherit') {
    refused(label, `/${field} inherits, so the operator gave nothing`)
  }
  const held =
    relied === 'quantity'
      ? // Only an inheriting quantity reads the batch, refused above.
        heldQuantity({} as CaptureSnapshotDto, { quantity: selection } as never)
      : heldSelection(selection as never, undefined)
  if (held === undefined) {
    refused(label, `/${field} is unset, so the operator gave nothing`)
  }
  const value = 'value' in held ? (held.value as RecordValue) : held
  return checkedOperator(label, field, { via, value })
}

/**
 * A record value as a revision words it, with the text Review shows: a packaging, date code or
 * condition as Review's Keep words it, a condition by its label, a catalogue manufacturer by its
 * observation's label. Null for cleared or unknown, which have no text.
 */
function displayText(
  label: string,
  field: ValueField,
  value: RecordValue | null,
  known: Observations,
): string | null {
  if (value === null || (typeof value === 'object' && ('cleared' in value || 'unknown' in value))) {
    return null
  }
  if (field === 'quantity' || field === 'mpn') {
    return typeof value === 'string' ? value : refused(label, `/${field} is not text`)
  }
  if (field === 'condition' && (STOCK_CONDITIONS as readonly unknown[]).includes(value)) {
    return STOCK_CONDITION_LABELS[value as (typeof STOCK_CONDITIONS)[number]]
  }
  if (field === 'manufacturer') {
    if (typeof value === 'object' && 'name' in value) {
      return value.name
    }
    const pk = typeof value === 'object' && 'company_pk' in value ? value.company_pk : undefined
    // As `observedManufacturer` reads it: only a company mapped as a manufacturer.
    const company = known.find(
      (item) =>
        item.model === 'company' &&
        (item.mapping as { manufacturer?: boolean } | undefined)?.manufacturer === true &&
        item.pk === pk,
    )
    return company?.label ?? refused(label, '/observations has no such manufacturer')
  }
  // Packaging is an object and the other facts text, as `stockFactConfirm` reads them.
  const shaped = field === 'packaging' ? typeof value === 'object' : typeof value === 'string'
  const kept = shaped ? stockFactConfirm(field, value) : null
  return kept?.text ?? refused(label, `/${field} has no text`)
}

const Options = object({ lot_id: Type.Optional(Id) })

/** The default lot's quantity: the lead's 500, then the operator's 480 in an edit. */
const defaultInput = (): ValueInput => ({
  field: 'quantity',
  agent: agentField('quantity', '500'),
  operator: operatorValue('quantity', { mode: 'set', value: '480' }),
  observations: [],
})

/**
 * An override, as `valueOverride` finds it in `input`: refused when it finds none, so equal
 * values or a field with no agent or no operator value cannot be built.
 */
export function overrideChange(
  options: { lot_id?: string; input?: ValueInput } = {},
): OverrideChangeDto {
  const label = 'OverrideChange'
  const { input: given, ...rest } = checkedArgument(label, options)
  checkedPart(label, Options, rest)
  const input = checkedInput(label, given ?? defaultInput())
  const override = valueOverride(input) ?? refused(label, '/input holds no override')
  // `valueOverride` finds one only when both sides are given.
  const agent = input.agent as LotField
  const operator = input.operator as OperatorValue
  return checkedPart(label, OverrideChange, {
    kind: 'override',
    lot_id: options.lot_id ?? TEST_IDS.lot,
    field: input.field,
    proposal_id: agent.proposal_id,
    agent_value: displayText(label, input.field, override.agent, input.observations),
    operator_value: displayText(label, input.field, override.operator, input.observations),
    via: operator.via,
    pair: override.pair,
  })
}

/** The value in force in `input`, by default the operator's 480 for the default lot's quantity. */
export function valueChange(options: { lot_id?: string; input?: ValueInput } = {}): ValueChangeDto {
  const label = 'ValueChange'
  const { input: given, ...rest } = checkedArgument(label, options)
  checkedPart(label, Options, rest)
  const input = checkedInput(label, given ?? defaultInput())
  const field = checkedPart(label, ReliedValueField, input.field) as ReliedField
  const lot = options.lot_id ?? TEST_IDS.lot
  const { value } = valueInForce(input)
  return checkedPart(label, ValueChange, {
    kind: 'value',
    lot_id: lot,
    field,
    to: displayText(label, field, value, input.observations),
    ref: valueRef(lot, field, value),
  })
}

/** One fact's sides; `stale` when the value in force is Examine's from a stale or withdrawn record. */
interface SlotInput {
  agent?: LotField
  operator?: OperatorValue
  stale?: true
}

const LotValuesOptions = object({
  lot_id: Type.Optional(Id),
  settings: Type.Optional(AgentDecisionSettings),
  values: Type.Optional(
    Type.Object(
      Object.fromEntries(
        RELIED_VALUE_FIELDS.map((field) => [
          field,
          Type.Optional(
            object({
              agent: Type.Optional(Type.Object({})),
              operator: Type.Optional(Type.Object({})),
              stale: Type.Optional(Type.Literal(true)),
            }),
          ),
        ]),
      ),
      { additionalProperties: false },
    ),
  ),
})

/**
 * How BI-071's rule uses the value in force (design D1). The operator's is rule 1's `accepted`;
 * with no value it is blank; Examine's from a stale or withdrawn record has no field in
 * `lotFields`, so it is blank; otherwise `valueOutcome` decides, told whether the operator gave it.
 */
function slotUse(
  input: ValueInput,
  from: ValueInForce['from'],
  stale: boolean,
  settings: AgentDecisionSettingsDto,
): ValueUse {
  if (!from || (from.kind === 'agent' && stale)) {
    return 'blank'
  }
  if (!input.agent) {
    return 'accepted'
  }
  return valueOutcome({ ...input.agent, operator: from.kind === 'operator' }, settings).used
}

/**
 * A Research brief's values entry for the default lot, each slot built from `valueInForce` and
 * BI-071's `valueOutcome` under `settings` (the defaults unless given): Examine's quantity of 10,
 * and no packaging, date code or condition.
 */
export function lotValues(
  options: {
    lot_id?: string
    settings?: AgentDecisionSettingsDto
    values?: Partial<Record<ReliedField, SlotInput>>
  } = {},
): BriefValuesEntryDto {
  const label = 'LotValues'
  checkedArgument(label, options)
  checkedPart(label, LotValuesOptions, options)
  const lot = options.lot_id ?? TEST_IDS.lot
  const settings = options.settings ?? DEFAULT_DECISION_SETTINGS
  const defaults: Partial<Record<ReliedField, SlotInput>> = {
    quantity: { agent: agentField('quantity', '10') },
  }
  const values = RELIED_VALUE_FIELDS.map((field) => {
    const slot = options.values?.[field] ?? defaults[field] ?? {}
    if (slot.stale && !slot.agent) {
      refused(label, `/values/${field}/stale names no Examine value`)
    }
    const input = checkedInput(label, {
      field,
      agent: slot.agent,
      operator: slot.operator,
      observations: [],
    })
    const { value, from } = valueInForce(input)
    return {
      field,
      value,
      from: !from
        ? null
        : from.kind === 'operator'
          ? { kind: 'operator' }
          : { kind: 'agent', stage: from.step, proposal_id: from.proposal_id },
      used: slotUse(input, from, slot.stale === true, settings),
      ref: valueRef(lot, field, value),
    }
  })
  return checkedPart(label, BriefValuesEntry, {
    kind: 'values',
    lot_id: lot,
    values: values as BriefValuesEntryDto['values'],
  })
}
