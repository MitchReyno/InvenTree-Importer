import { attributedPks } from './effects-evidence.ts'
import type { EffectKind } from './effects-plan.ts'
import { responseObject } from '#/execution/response.ts'

/**
 * What InvenTree's 400 to each kind's write says. `nothing_stored`: it validates before it
 * saves, or undoes the save, so no record was made and an update's record holds what it did.
 * `may_be_kept`: an attachment's row and file are saved, then the row is saved again with plugin
 * validation and no transaction (common/models.py:2005-2047), so a 400 can follow a kept file.
 * The change's notes cite the source for each kind.
 */
const REFUSAL_SAYS = {
  create_stock: 'nothing_stored',
  create_part: 'nothing_stored',
  parameter: 'nothing_stored',
  manufacturer: 'nothing_stored',
  supplier: 'nothing_stored',
  create_location: 'nothing_stored',
  create_company: 'nothing_stored',
  create_category: 'nothing_stored',
  create_template: 'nothing_stored',
  create_category_link: 'nothing_stored',
  create_manufacturer: 'nothing_stored',
  parameter_fill: 'nothing_stored',
  part_image: 'nothing_stored',
  link_stock_barcode: 'nothing_stored',
  stock_tags: 'nothing_stored',
  stock_note: 'nothing_stored',
  parameter_change: 'nothing_stored',
  add_manufacturer_part: 'nothing_stored',
  add_supplier_part: 'nothing_stored',
  part_attachment: 'may_be_kept',
  datasheet_fill: 'may_be_kept',
  stock_attachment: 'may_be_kept',
  manufacturer_datasheet: 'may_be_kept',
  create_order: 'nothing_stored',
  order_note: 'nothing_stored',
  // InvenTree saves the line, then the order, in two steps; reading the lines settles it.
  create_order_line: 'may_be_kept',
  issue_order: 'nothing_stored',
  complete_order: 'nothing_stored',
} as const satisfies Record<EffectKind | 'create_stock', 'nothing_stored' | 'may_be_kept'>

/** One write of an effect as the journal keeps it. */
interface SentWrite {
  outcome: string | null
  status: number | null
  responseBytes: Buffer | null
}

/**
 * Whether a write's reply is InvenTree's own refusal of its values: a 400 with a JSON object, kept
 * whole, that names no record. A 401, 403, 404 or 429 says nothing about the values, nor does a
 * proxy's page.
 */
function isRefusal({ outcome, status, responseBytes }: SentWrite) {
  if (outcome !== 'response' || status !== 400 || !responseBytes) {
    return false
  }
  try {
    return attributedPks(responseObject(responseBytes)).length === 0
  } catch {
    return false
  }
}

/**
 * Whether InvenTree refused an effect and so stored nothing for it. `sent` is every write of it
 * that may have reached InvenTree: one lost reply among them leaves the effect unknown.
 */
export function writeRefused(kind: string, sent: readonly SentWrite[]) {
  const nothingStored =
    Object.hasOwn(REFUSAL_SAYS, kind) &&
    REFUSAL_SAYS[kind as keyof typeof REFUSAL_SAYS] === 'nothing_stored'
  return nothingStored && sent.length > 0 && sent.every(isRefusal)
}

const BARCODE_TAKEN = new Set(['Barcode is already in use', 'Existing barcode found'])

/**
 * Whether a receive was refused because its key is in use, in either of InvenTree's wordings
 * (`sequence_receive_barcode_taken.json`). An earlier send of the same receive may be what used it,
 * so this refusal alone doesn't say that nothing was stored.
 */
export function barcodeTaken({ status, responseBytes }: SentWrite) {
  const holds = (value: unknown): boolean =>
    typeof value === 'string'
      ? BARCODE_TAKEN.has(value)
      : typeof value === 'object' && value !== null && Object.values(value).some(holds)

  try {
    return status === 400 && responseBytes !== null && holds(responseObject(responseBytes))
  } catch {
    return false
  }
}
