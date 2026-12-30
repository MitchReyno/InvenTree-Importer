import type { Snapshot } from '#/capture/types'
import { settingsValues, supplierName } from '#/capture/settings-model'
import { KeyValue, Small } from '#/components/ui'

/** The supplier the batch's order was made with, which can't change while it holds. */
export function HeldSupplier({ batch }: { batch: Snapshot }) {
  const name = supplierName(batch, settingsValues(batch)) ?? 'No supplier'
  return (
    <div>
      <KeyValue rows={[{ label: 'Supplier', value: name, state: 'plain' }]} />
      <Small>The batch’s purchase order is from this supplier.</Small>
    </div>
  )
}
