import styled from 'styled-components'
import type { CapturePurchaseOrderDto, CaptureSettingsIntentDto } from '@invimport/contracts'
import { holdsSettings, type BatchOrder } from '#/changes/orders'
import type { orderProblems } from '#/capture/settings-model'
import { Small } from '#/components/ui'
import { AutoValueField, CheckboxLabel, ChoiceGroup, NotesField, type AutoValue } from '#/forms'
import { space } from '#/theme/generated/tokens'
import { HeldOrder } from './HeldOrder'

type OrderFields = CaptureSettingsIntentDto['order']

type Props = {
  batchId: string
  order: OrderFields
  orderNote: string | null
  purchaseOrder: CapturePurchaseOrderDto | undefined
  /** Null while no round makes the order; undefined until the rounds are read. */
  held: BatchOrder | null | undefined
  /** The batch has no supplier for an order to be from. */
  needsSupplier: boolean
  problems: ReturnType<typeof orderProblems>
  /** Why the last change to the order was refused and put back. */
  refusal: string | null
  disabled: boolean
  onEnabled: (enabled: boolean) => void
  onChoice: (choice: Partial<CapturePurchaseOrderDto>) => void
  /** `typed` while the operator is typing the value itself. */
  onOrder: (order: OrderFields, typed: boolean) => void
  onNote: (note: string | null) => void
}

const RECEIVING = [
  {
    id: 'receive',
    label: 'Receive the lots on it',
    help: 'The order is placed, and each lot’s stock comes in against its line.',
  },
  {
    id: 'link',
    label: 'Only link their stock',
    help: 'Stock is added as usual and names the order, whose lines stay unreceived.',
  },
] as const

const MISSING_SKU = [
  {
    id: 'link',
    label: 'Link without a line',
    help: 'Its stock names the order, which gets no line for it.',
  },
  {
    id: 'ask',
    label: 'Ask for the number',
    help: 'The lot can’t be prepared until Records has one.',
  },
  {
    id: 'placeholder',
    label: 'Use a placeholder',
    help: 'Its supplier part gets a made-up number that starts with NO-SKU-.',
  },
] as const

const NUMBER_AUTO = 'No number will be sent unless one is entered'

/** Batch settings › Create a purchase order, with what the order is made with and holds. */
export function PurchaseOrderSettings({
  batchId,
  order,
  orderNote,
  purchaseOrder,
  held,
  needsSupplier,
  problems,
  refusal,
  disabled,
  onEnabled,
  onChoice,
  onOrder,
  onNote,
}: Props) {
  const on = purchaseOrder?.enabled === true
  const locked = held ? holdsSettings(held) : false

  function changeValue(field: keyof OrderFields, value: AutoValue) {
    const was = order[field]
    const typed = value.mode === 'manual' && was.mode === 'manual'
    onOrder({ ...order, [field]: value }, typed)
  }

  return (
    <Section role="group" aria-label="Purchase order">
      <CheckboxLabel>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(event) => onEnabled(event.target.checked)}
        />
        Create a purchase order in InvenTree
      </CheckboxLabel>
      {refusal && <Small role="alert">{refusal}</Small>}
      {on && purchaseOrder && (
        <>
          {needsSupplier && !locked && (
            <Small role="status">The order needs a supplier. Choose one above.</Small>
          )}
          {held && <HeldOrder batchId={batchId} order={held} settings={order} />}
          {!locked && (
            <Fields>
              <AutoValueField
                label="Order number"
                type="text"
                value={order.reference}
                error={problems.number}
                autoHint={NUMBER_AUTO}
                disabled={disabled}
                onChange={(value) => changeValue('reference', value)}
              />
              <AutoValueField
                label="Purchase date"
                type="date"
                value={order.purchase_date}
                error={problems.date}
                autoHint="The day the order is made, unless one is entered"
                disabled={disabled}
                onChange={(value) => changeValue('purchase_date', value)}
              />
            </Fields>
          )}
          <NotesField
            toggleLabel="Add order notes"
            label="Order notes"
            value={orderNote}
            disabled={disabled}
            onChange={onNote}
          />
          {held?.made === 'made' && (
            <Small>InvenTree keeps the notes the order was made with.</Small>
          )}
          <ChoiceGroup
            legend="Receiving"
            choices={RECEIVING}
            value={purchaseOrder.receiving}
            disabled={disabled}
            onChange={(receiving) => onChoice({ receiving })}
          />
          <ChoiceGroup
            legend="Lots without a supplier part number"
            choices={MISSING_SKU}
            value={purchaseOrder.missing_sku}
            disabled={disabled}
            onChange={(missingSku) => onChoice({ missing_sku: missingSku })}
          />
        </>
      )}
    </Section>
  )
}

const Section = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`
const Fields = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: ${space[5]};
`
