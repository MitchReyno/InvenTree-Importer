import { COMPANY_PART_NUMBER_MAX_CHARACTERS } from '@invimport/contracts'
import { storesExactly } from './parameter-values.ts'

/** Whether InvenTree keeps this MPN or SKU as it is. */
export function validCompanyPartNumber(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    [...value].length <= COMPANY_PART_NUMBER_MAX_CHARACTERS &&
    storesExactly(value)
  )
}
