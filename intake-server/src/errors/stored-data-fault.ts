import { DecodeError } from '@invimport/contracts/json'
import { IntakeError } from './intake-error.ts'
import { Refusal } from './refusal.ts'

/**
 * Stored data that can't be trusted, found where the module has no refusal of its own: a record
 * another one needs is gone, or contradicts it.
 */
export class StoredDataDamaged extends IntakeError {
  constructor(public readonly code: string) {
    super(code, { damaged: true })
  }
}

/**
 * Whether an error says that stored data is damaged: one of ours marked `damaged`, or a
 * `DecodeError`, which every check of stored bytes throws.
 */
export function isStoredDataFault(error: unknown): boolean {
  return error instanceof DecodeError || (error instanceof IntakeError && error.damaged)
}

/** Whether an answer hides damaged stored data: a refusal, or any error, that a fault caused. */
export function causedByStoredData(error: Error): boolean {
  const { cause } = error
  return isStoredDataFault(cause) || (cause instanceof Error && causedByStoredData(cause))
}

/**
 * What a command answers when its work meets damaged stored data. It speaks for this attempt only,
 * which saved nothing; `cause` is the fault, for the log.
 */
export class StoredDataRefusal extends Refusal {
  constructor(cause: unknown) {
    super(409, 'stored_data_damaged', { cause })
  }
}
