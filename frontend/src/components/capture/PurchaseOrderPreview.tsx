import { useId, useState } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { CaptureSettingsIntentDto } from '@invimport/contracts'
import { DisabledFeature, Button } from '#/components/ui'
import { AutoValueField, CheckboxLabel, NotesField } from '#/forms'

type Props = {
  order: CaptureSettingsIntentDto['order']
  orderNote: string | null
  /** Whether the server has said where the app writes. */
  targetKnown: boolean
}

const noop = () => undefined

const CANNOT_ORDER =
  'This app isn’t set up to make purchase orders in InvenTree. The preview shows the order details kept with this batch.'
const NOT_KNOWN = 'The app is still checking whether it can make purchase orders in InvenTree.'

/**
 * For an app that can't write purchase orders, such as a read-only one. It shows the order details
 * kept with the batch, with every control disabled, and saves nothing.
 */
export function PurchaseOrderPreview({ order, orderNote, targetKnown }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <Unavailable>
      <DisabledFeature explanation={targetKnown ? CANNOT_ORDER : NOT_KNOWN}>
        {(disabled) => (
          <CheckboxLabel>
            <input type="checkbox" {...disabled} />
            Create a purchase order in InvenTree
          </CheckboxLabel>
        )}
      </DisabledFeature>
      <Toggle
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-preview`}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Hide purchase order preview' : 'Show purchase order preview'}
      </Toggle>
      {open && (
        <Preview id={`${id}-preview`}>
          <AutoValueField
            label="Order number"
            type="text"
            value={order.reference}
            onChange={noop}
            disabled
          />
          <AutoValueField
            label="Purchase date"
            type="date"
            value={order.purchase_date}
            onChange={noop}
            disabled
          />
          <NotesField
            toggleLabel="Add order notes"
            label="Order notes"
            value={orderNote}
            onChange={noop}
            disabled
          />
        </Preview>
      )}
    </Unavailable>
  )
}

const Unavailable = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`
const Toggle = styled(Button)`
  justify-self: start;
`
const Preview = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: ${space[5]};
`
