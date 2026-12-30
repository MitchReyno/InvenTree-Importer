import type { ManualRunDto, SupportedEffectResultDto } from '@invimport/contracts'
import { existingPart } from './file-effects'
import { orderPath } from './orders'
import type { ByHand } from './way-on'

type Effect = SupportedEffectResultDto

const record = (name: string, path: (pk: string) => string, pk: string | null | undefined) =>
  pk ? { title: `${name} #${pk}`, path: path(pk) } : null

/**
 * The record in InvenTree that a step is to be done on by hand, as its web app has it: the one the
 * step or its file names, or the one made by the step in `effects` it names. Null while its number
 * isn't known.
 */
export function byHandRecord(
  on: ByHand,
  effect: Effect,
  effects: readonly Effect[],
  {
    round_order: order,
    part_attachments: files,
  }: Pick<ManualRunDto, 'round_order' | 'part_attachments'>,
) {
  switch (on) {
    case 'stock':
      return record('stock item', (pk) => `web/stock/item/${pk}/`, effect.stock_item)
    case 'order':
      return record('purchase order', orderPath, order?.pk)
    case 'maker': {
      const { manufacturer_part: held, manufacturer_part_operation_key: key } = effect.inputs
      const made = effects.find((item) => item.operation_key === key)
      const pk = held ?? madePk(made)
      return record('manufacturer part', (id) => `web/purchasing/manufacturer-part/${id}/`, pk)
    }
    case 'part': {
      const made = effects.find(
        ({ kind, operation_key: key }) =>
          kind === 'create_part' && effect.dependencies.includes(key),
      )
      // A Part an earlier round made is named by its file alone.
      const file = files?.find((item) => item.artifact_key === effect.inputs.artifact_key)
      const pk = existingPart(effect) || (file?.part_id ?? madePk(made))
      return record('Part', (id) => `web/part/${id}/`, pk)
    }
  }
}

const madePk = (made: Effect | undefined) =>
  made?.certainty === 'confirmed' && made.remote_pks.length === 1 ? made.remote_pks[0] : undefined
