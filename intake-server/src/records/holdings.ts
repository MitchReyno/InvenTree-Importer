import type { ExistingPartHoldingsDto } from '@invimport/contracts'
import { proveCompleteList } from '#/inventory/complete-list.ts'
import type { MatchListResult, PartReader } from '#/inventory/match-reads.ts'
import { LIST_MAX_PAGE_SIZE } from '#/inventory/transport.ts'

const PAGE = { limit: LIST_MAX_PAGE_SIZE, offset: 0 }

type HeldReads = Pick<PartReader, 'targetContextId' | 'partFlags' | 'heldParameters' | 'list'>

/** The rows a list gave, and whether they are all there are; null when it gave none it can use. */
function held<Row extends { pk: string }, Shown>(
  result: MatchListResult<Row>,
  show: (row: Row) => Shown,
) {
  return result.kind === 'found'
    ? {
        rows: result.rows.map(show),
        complete: proveCompleteList([result], null).kind === 'complete',
      }
    : null
}

/** Reads what one existing Part holds that a change can replace or add beside, on request only. */
export function partHoldingsReader(reader: HeldReads) {
  return async (part: string): Promise<ExistingPartHoldingsDto> => {
    const base = { target_context_id: reader.targetContextId, part_pk: part }
    const nothing = {
      locked: false,
      purchaseable: null,
      parameters: null,
      manufacturer_parts: null,
      supplier_parts: null,
    }
    const flags = await reader.partFlags(part)
    if (flags.kind !== 'found') {
      return { ...base, status: flags.kind, ...nothing }
    }
    const [parameters, manufacturerParts, supplierParts] = await Promise.all([
      reader.heldParameters(part),
      reader.list({ kind: 'list_manufacturer_parts', part, ...PAGE }),
      reader.list({ kind: 'list_supplier_parts', part, ...PAGE }),
    ])
    return {
      ...base,
      status: 'found',
      locked: flags.value.locked,
      purchaseable: flags.value.purchaseable,
      parameters: held(parameters, ({ pk, template, name, data }) => ({
        row_pk: pk,
        template_pk: template,
        name,
        data,
      })),
      manufacturer_parts: held(manufacturerParts, (row) => ({
        row_pk: row.pk,
        company_pk: row.manufacturer,
        company: row.manufacturer_name,
        number: row.MPN,
      })),
      supplier_parts: held(supplierParts, (row) => ({
        row_pk: row.pk,
        company_pk: row.supplier,
        company: row.supplier_name,
        number: row.SKU,
      })),
    }
  }
}
