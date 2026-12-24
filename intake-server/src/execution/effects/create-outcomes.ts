import type { EffectKind } from './effects-plan.ts'
import { responseObject } from '#/execution/response.ts'

/**
 * What InvenTree 1.5.0's 400 to each kind's write says. `nothing_made`: it validates and saves the
 * record in one step, or undoes the save. `may_be_kept`: an attachment's row and file are saved,
 * then the row is saved again with plugin validation and no transaction (common/models.py:2005-2047),
 * so a 400 can follow a kept file. `names_target`: the write names the record it changes, so a check
 * of that record settles it.
 */
const REFUSAL_SAYS = {
  create_stock: 'nothing_made',
  create_part: 'nothing_made',
  parameter: 'nothing_made',
  manufacturer: 'nothing_made',
  supplier: 'nothing_made',
  create_location: 'nothing_made',
  create_company: 'nothing_made',
  create_category: 'nothing_made',
  create_template: 'nothing_made',
  create_category_link: 'nothing_made',
  create_manufacturer: 'nothing_made',
  // Adding a value; filling an empty row names that row, so it never lacks a record.
  parameter_fill: 'nothing_made',
  part_attachment: 'may_be_kept',
  datasheet_fill: 'may_be_kept',
  stock_attachment: 'may_be_kept',
  part_image: 'names_target',
  link_stock_barcode: 'names_target',
  stock_tags: 'names_target',
} as const satisfies Record<EffectKind | 'create_stock', RefusalSays>

type RefusalSays = 'nothing_made' | 'may_be_kept' | 'names_target'

function refusalSays(kind: string): RefusalSays | null {
  return Object.hasOwn(REFUSAL_SAYS, kind) ? REFUSAL_SAYS[kind as keyof typeof REFUSAL_SAYS] : null
}

/** One write of an effect as the journal keeps it. */
interface SentWrite {
  outcome: string | null
  status: number | null
  responseBytes: Buffer | null
}

/**
 * Whether a write's reply is InvenTree's own refusal of its values: a 400 with a JSON object, kept
 * whole. A 401, 403, 404 or 429 says nothing about the values, nor does a proxy's page.
 */
function isRefusal({ outcome, status, responseBytes }: SentWrite) {
  if (outcome !== 'response' || status !== 400 || !responseBytes) {
    return false
  }
  try {
    responseObject(responseBytes)
    return true
  } catch {
    return false
  }
}

/**
 * Whether InvenTree refused an effect and so made nothing. `sent` is every write of it that may
 * have reached InvenTree, none of which gave a record.
 */
export function createRefused(kind: string, sent: readonly SentWrite[]) {
  return refusalSays(kind) === 'nothing_made' && sent.length > 0 && sent.every(isRefusal)
}

/** Whether a kind's write can leave a record that nothing names, for the operator to answer for. */
export function canLoseRecord(kind: string) {
  const says = refusalSays(kind)
  return says === 'nothing_made' || says === 'may_be_kept'
}
