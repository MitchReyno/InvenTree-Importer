import { Type, type TObject } from '@sinclair/typebox'
import { BriefValuesEntry, type BriefValuesEntryDto } from '../brief.ts'
import { RELIED_VALUE_FIELDS } from '../processing.ts'
import {
  OverrideChange,
  ValueChange,
  type OverrideChangeDto,
  type ValueChangeDto,
} from '../sessions.ts'
import { overridePair, valueRef } from '../value-in-force.ts'
import { checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'

/**
 * The lead's quantity of 500 for the default lot, replaced by the operator's 480 in an edit. The
 * pair is worked out from the display values, which are the record's for a quantity; give `pair`
 * for a value whose record form differs.
 */
export function overrideChange(overrides: Partial<OverrideChangeDto> = {}): OverrideChangeDto {
  checkedArgument('OverrideChange', overrides)
  checkedPart('OverrideChange', Type.Partial(OverrideChange), overrides)
  const agent = overrides.agent_value === undefined ? '500' : overrides.agent_value
  const operator = overrides.operator_value === undefined ? '480' : overrides.operator_value
  return checkedPart('OverrideChange', OverrideChange, {
    kind: 'override',
    lot_id: TEST_IDS.lot,
    field: 'quantity',
    proposal_id: TEST_IDS.proposal,
    agent_value: agent,
    operator_value: operator,
    via: 'edit',
    pair: overridePair(agent ?? { unknown: true }, operator ?? { cleared: true }),
    ...overrides,
  })
}

/** The default lot's quantity, now 480, with the reference `valueRef` gives it. */
export function valueChange(overrides: Partial<ValueChangeDto> = {}): ValueChangeDto {
  checkedArgument('ValueChange', overrides)
  checkedPart('ValueChange', Type.Partial(ValueChange), overrides)
  const lot = overrides.lot_id ?? TEST_IDS.lot
  const field = overrides.field ?? 'quantity'
  const to = overrides.to === undefined ? '480' : overrides.to
  return checkedPart('ValueChange', ValueChange, {
    kind: 'value',
    lot_id: lot,
    field,
    to,
    ref: valueRef(lot, field, to),
    ...overrides,
  })
}

type LotValue = BriefValuesEntryDto['values'][number]
type Given = Omit<LotValue, 'field' | 'ref'>

const VALUE_ITEMS = BriefValuesEntry.properties.values.items.anyOf as readonly TObject[]
const LotValuesOptions = Type.Object(
  {
    lot_id: Type.Optional(BriefValuesEntry.properties.lot_id),
    values: Type.Optional(
      Type.Object(
        Object.fromEntries(
          RELIED_VALUE_FIELDS.map((field, index) => [
            field,
            Type.Optional(Type.Omit(VALUE_ITEMS[index], ['field', 'ref'])),
          ]),
        ),
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)

/**
 * A Research brief's values entry for the default lot: Examine's quantity of 10 accepted, and no
 * packaging, date code or condition, each with the reference `valueRef` gives it.
 */
export function lotValues(
  options: {
    lot_id?: string
    values?: Partial<Record<(typeof RELIED_VALUE_FIELDS)[number], Given>>
  } = {},
): BriefValuesEntryDto {
  checkedArgument('LotValues', options)
  checkedPart('LotValues', LotValuesOptions, options)
  const lot = options.lot_id ?? TEST_IDS.lot
  const defaults: Record<string, Given> = {
    quantity: {
      value: '10',
      from: { kind: 'agent', stage: 'examine', proposal_id: TEST_IDS.proposal },
      used: 'accepted',
    },
  }
  const none: Given = { value: null, from: null, used: 'blank' }
  const values = RELIED_VALUE_FIELDS.map((field) => {
    const given = options.values?.[field] ?? defaults[field] ?? none
    return { field, ...given, ref: valueRef(lot, field, given.value) } as LotValue
  })
  return checkedPart('LotValues', BriefValuesEntry, { kind: 'values', lot_id: lot, values })
}
