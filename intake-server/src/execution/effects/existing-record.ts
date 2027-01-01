import { responseObject, responsePk } from '#/execution/response.ts'
import { PARAMETER_VALUE_MAX_CHARACTERS } from '@invimport/contracts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import type { CreatedPk } from './catalogue-plan.ts'
import { companyPartRows, type CompanyPartRow } from './company-part-absence.service.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { existingPartChangeKey, isCompanyPartKind } from './existing-part-changes.ts'
import { changedParameter } from './parameter-change.ts'
import { resolvedInput } from './catalogue-body.ts'

/**
 * What InvenTree already held where a change was refused, the item a stock line may repeat, or an
 * order someone moved to another status.
 */
export interface ExistingRecord {
  pk: string
  /** The parameter's value, the company part's MPN or SKU, or the order's status; null for none. */
  value: string | null
}

function shown(pk: string, value: string | null): ExistingRecord {
  const fits = value !== null && [...value].length <= PARAMETER_VALUE_MAX_CHARACTERS
  return { pk, value: fits ? value : null }
}

/** The row to name: the approved number's when the company has it, else its first. */
function namedRow(rows: readonly CompanyPartRow[], number: string) {
  const byPk = [...rows].sort((left, right) => (BigInt(left.pk) < BigInt(right.pk) ? -1 : 1))
  return byPk.find((row) => row.number === number) ?? byPk[0]
}

/** The record a change's conflict names, read from the conflict's own retained reply. */
export function existingRecord(
  plan: EffectsPlan,
  operationKey: string,
  conflict: { reason: SupportedConflictReason; responseBytes: Buffer | null } | undefined,
  attributed: CreatedPk,
): ExistingRecord | null {
  if (!conflict?.responseBytes) {
    return null
  }
  if (conflict.reason === 'earlier_stock_found') {
    return shown(responsePk(responseObject(conflict.responseBytes).pk), null)
  }
  if (conflict.reason === 'order_status_changed') {
    const { pk, status_text: status } = responseObject(conflict.responseBytes)
    return shown(responsePk(pk), typeof status === 'string' ? status : null)
  }
  if (conflict.reason === 'existing_value_changed') {
    const change = plan.existingPartChanges?.find(
      (item) => existingPartChangeKey(item) === operationKey,
    )
    const row =
      change?.kind === 'parameter_change' ? changedParameter(change, conflict.responseBytes) : null
    return row && shown(row.pk, row.data)
  }
  if (
    conflict.reason !== 'manufacturer_part_present' &&
    conflict.reason !== 'supplier_part_present'
  ) {
    return null
  }
  const effect = plan.effects.find((item) => item.operationKey === operationKey)
  const input = effect && resolvedInput(effect.input, attributed)
  if (!effect || !input || !isCompanyPartKind(effect.kind)) {
    return null
  }
  const company = input.manufacturer ?? input.supplier
  const found = companyPartRows(effect.kind, input.part, company, conflict.responseBytes)
  const row = found && namedRow(found.rows, input.MPN ?? input.SKU)
  return row ? shown(row.pk, row.number) : null
}
