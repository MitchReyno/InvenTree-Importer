import type { ChangeFinding } from './parameter-change.ts'

export type CompanyPartRole = 'manufacturer' | 'supplier'

/**
 * InvenTree 1.5.0 takes a company part only of a purchaseable Part and for a company of its role
 * (`limit_choices_to`, company/models.py). It refuses the list that would show one too, without
 * saying why, so preparation and the executor both check these first.
 */
export function partPurchaseableFinding(part: { purchaseable?: unknown }): ChangeFinding {
  if (typeof part.purchaseable !== 'boolean') {
    return 'unknown'
  }
  return part.purchaseable ? 'held' : 'part_not_purchaseable'
}

export function companyRoleFinding(
  company: Record<CompanyPartRole, boolean>,
  role: CompanyPartRole,
): ChangeFinding {
  return company[role] ? 'held' : 'company_role_missing'
}
