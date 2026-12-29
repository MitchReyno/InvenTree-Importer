import { validate, type ProcessingInputV7Dto } from '@invimport/contracts'

/** A sealed session manifest relayed to the VM, checked against its contract. */
export function sessionManifest(value: unknown): ProcessingInputV7Dto {
  validate('ProcessingInputV7', value)
  return value as ProcessingInputV7Dto
}
