import {
  shownSku,
  type ManualOrderLotDto,
  type ManualPreviewDto,
  type PreparationNodeDto,
} from '@invimport/contracts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { placeholderKey } from '#/execution/effects/purchase-order-plan.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'

export const orderNodeKey = (draftId: string) => `order:${draftId}`

export const orderLineNodeKey = (lotId: string) => `order_line:${lotId}`

export const placeholderNodeKey = (subjectId: string) => `supplier_part:order:${subjectId}`

/** Whether a new Part's supplier part is the made-up one its order line needs. */
export const isPlaceholderEffect = (effect: { operationKey: string; partSubjectId: string }) =>
  effect.operationKey === placeholderKey(effect.partSubjectId)

type OrderNode = Pick<PreparationNodeDto, 'key' | 'kind' | 'label' | 'state'> &
  Partial<PreparationNodeDto>

const joined = (parts: (string | false | null)[]) => parts.filter(Boolean).join(' · ')

/** `3 packs of 10 · 1.20 AUD each pack`, or without what the line has none of. */
function lineDetail({ packs, pack_size: size, price }: NonNullable<ManualOrderLotDto['line']>) {
  const single = size === '1'
  return joined([
    single ? `${packs} pcs` : `${packs} ${packs === '1' ? 'pack' : 'packs'} of ${size}`,
    price && `${price.amount} ${price.currency} ${single ? 'each' : 'a pack'}`,
  ])
}

/**
 * The plan's order, its lines and any made-up supplier part, as the preparation showed them. The
 * order InvenTree has stays `exists`: only what is made counts as new.
 */
export function orderNodes(plan: ExecutablePlan, preview: ManualPreviewDto): OrderNode[] {
  const order = isEffectsPlan(plan) ? plan.purchaseOrder : undefined
  const shown = preview.order_plan
  if (!order || !shown) {
    return []
  }
  const orderKey = orderNodeKey(order.draftId)

  const lines = shown.lots.flatMap(({ lot_id: lotId, line }): OrderNode[] => {
    if (!line) {
      return []
    }
    const label = preview.effects.find((effect) => effect.lot_id === lotId)?.lot_label ?? 'Lot'
    return [
      {
        key: orderLineNodeKey(lotId),
        kind: 'order_line',
        label: `${label} · ${shownSku(line.supplier_part.number)}`,
        state: line.state,
        detail: lineDetail(line),
        parent_key: orderKey,
        lot_id: lotId,
      },
    ]
  })
  const placeholders = order.placeholders.map(({ subjectId, sku }): OrderNode => ({
    key: placeholderNodeKey(subjectId),
    kind: 'supplier_part',
    label: `${shownSku(sku)} · ${shown.supplier_label}`,
    state: 'new',
    detail: 'A placeholder for the supplier’s own number',
    parent_key: `part:${subjectId}`,
    part_subject_id: subjectId,
  }))
  return [
    {
      key: orderKey,
      kind: 'purchase_order',
      label: shown.existing?.label ?? `Order from ${shown.supplier_label}`,
      state: shown.existing ? 'exists' : 'new',
      detail:
        joined([
          shown.existing && shown.supplier_label,
          // InvenTree's own may have been changed since it was made with these.
          !shown.existing && shown.number,
          !shown.existing && shown.purchase_date,
          order.finishes && 'This round finishes it',
        ]) || null,
    },
    ...lines,
    ...placeholders,
  ]
}
