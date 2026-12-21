import { Type, type TObject } from '@sinclair/typebox'
import { BriefValuesEntry, LOT_VALUE_SCHEMAS, type BriefValuesEntryDto } from '../brief.ts'
import { CaptureSnapshot, type CaptureSnapshotDto } from '../capture.ts'
import { STOCK_CONDITIONS, STOCK_CONDITION_LABELS } from '../capture-stock.ts'
import { LotValueField, RELIED_VALUE_FIELDS, ReliedValueField } from '../processing.ts'
import { stockFactConfirm } from '../records-stock.ts'
import { Id, PositivePk } from '../scalars.ts'
import {
  OverrideChange,
  ValueChange,
  type OverrideChangeDto,
  type ValueChangeDto,
} from '../sessions.ts'
import {
  overridePair,
  valueRef,
  type RecordValue,
  type ReliedField,
  type ValueField,
} from '../value-in-force.ts'
import { checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'

const object = <T extends Parameters<typeof Type.Object>[0]>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const recordText = Type.String({ minLength: 1, maxLength: 256 })
/** A value in its record's form, as `RecordValue` types it. */
const RecordValueSchema = Type.Union([
  recordText,
  object({ kind: recordText, seal: Type.Optional(recordText) }),
  object({ company_pk: PositivePk }),
  object({ name: recordText }),
  object({ cleared: Type.Literal(true) }),
  object({ unknown: Type.Literal(true) }),
])
const observations = Type.Optional(CaptureSnapshot.properties.observations)

type Observations = CaptureSnapshotDto['observations']

function refused(label: string, path: string): never {
  throw new Error(`${label} refuses the built value: ${path}`)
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
    const company = known.find((item) => item.model === 'company' && item.pk === pk)
    return company?.label ?? refused(label, '/observations has no such company')
  }
  // Packaging is an object and the other facts text, as `stockFactConfirm` reads them.
  const shaped = field === 'packaging' ? typeof value === 'object' : typeof value === 'string'
  const kept = shaped ? stockFactConfirm(field, value) : null
  return kept?.text ?? refused(label, `/${field} has no text`)
}

const OverrideOptions = object({
  lot_id: Type.Optional(Id),
  field: Type.Optional(LotValueField),
  proposal_id: Type.Optional(Id),
  via: Type.Optional(OverrideChange.properties.via),
  agent: Type.Optional(RecordValueSchema),
  operator: Type.Optional(RecordValueSchema),
  observations,
})

/**
 * An override of the default lot's quantity: the lead's 500, replaced by the operator's 480 in an
 * edit. Each side is a record value, as an override always has both (design D1); the display text
 * and the pair are worked out from them.
 */
export function overrideChange(
  options: {
    lot_id?: string
    field?: ValueField
    proposal_id?: string
    via?: OverrideChangeDto['via']
    agent?: RecordValue
    operator?: RecordValue
    observations?: Observations
  } = {},
): OverrideChangeDto {
  checkedArgument('OverrideChange', options)
  checkedPart('OverrideChange', OverrideOptions, options)
  const field = options.field ?? 'quantity'
  const agent = options.agent ?? '500'
  const operator = options.operator ?? '480'
  const known = options.observations ?? []
  return checkedPart('OverrideChange', OverrideChange, {
    kind: 'override',
    lot_id: options.lot_id ?? TEST_IDS.lot,
    field,
    proposal_id: options.proposal_id ?? TEST_IDS.proposal,
    agent_value: displayText('OverrideChange', field, agent, known),
    operator_value: displayText('OverrideChange', field, operator, known),
    via: options.via ?? 'edit',
    pair: overridePair(agent, operator),
  })
}

const ValueOptions = object({
  lot_id: Type.Optional(Id),
  field: Type.Optional(ReliedValueField),
  to: Type.Optional(Type.Union([RecordValueSchema, Type.Null()])),
})

/** The default lot's quantity, now 480; `to` is a record value, null for none. */
export function valueChange(
  options: { lot_id?: string; field?: ReliedField; to?: RecordValue | null } = {},
): ValueChangeDto {
  checkedArgument('ValueChange', options)
  checkedPart('ValueChange', ValueOptions, options)
  const lot = options.lot_id ?? TEST_IDS.lot
  const field = options.field ?? 'quantity'
  const to = options.to === undefined ? '480' : options.to
  return checkedPart('ValueChange', ValueChange, {
    kind: 'value',
    lot_id: lot,
    field,
    to: displayText('ValueChange', field, to, []),
    ref: valueRef(lot, field, to),
  })
}

type LotValue = BriefValuesEntryDto['values'][number]
type Given = Omit<LotValue, 'field' | 'ref'>

const LotValuesOptions = object({
  lot_id: Type.Optional(BriefValuesEntry.properties.lot_id),
  values: Type.Optional(
    Type.Object(
      Object.fromEntries(
        RELIED_VALUE_FIELDS.map((field, index) => [
          field,
          Type.Optional(Type.Omit(LOT_VALUE_SCHEMAS[index] as TObject, ['field', 'ref'])),
        ]),
      ),
      { additionalProperties: false },
    ),
  ),
})

/**
 * A Research brief's values entry for the default lot: Examine's quantity of 10 accepted, and no
 * packaging, date code or condition, each with the reference `valueRef` gives it.
 */
export function lotValues(
  options: {
    lot_id?: string
    values?: Partial<Record<ReliedField, Given>>
  } = {},
): BriefValuesEntryDto {
  checkedArgument('LotValues', options)
  checkedPart('LotValues', LotValuesOptions, options)
  const lot = options.lot_id ?? TEST_IDS.lot
  const defaults: Partial<Record<ReliedField, Given>> = {
    quantity: {
      value: '10',
      from: { kind: 'agent', stage: 'examine', proposal_id: TEST_IDS.proposal },
      used: 'accepted',
    },
  }
  const none: Given = { value: null, from: null, used: 'blank' }
  const values = RELIED_VALUE_FIELDS.map((field) => {
    const given = options.values?.[field] ?? defaults[field] ?? none
    return { field, ...given, ref: valueRef(lot, field, given.value) }
  })
  return checkedPart('LotValues', BriefValuesEntry, {
    kind: 'values',
    lot_id: lot,
    values: values as BriefValuesEntryDto['values'],
  })
}
