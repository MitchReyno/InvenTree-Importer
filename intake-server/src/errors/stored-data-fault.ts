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

/**
 * What a command answers when its work meets damaged stored data. It speaks for this attempt only,
 * which saved nothing; `cause` is the fault, for the log.
 */
export class StoredDataRefusal extends Refusal {
  constructor(cause: unknown) {
    super(409, 'stored_data_damaged', { cause })
  }
}

/**
 * Whether a refusal is a `StoredDataRefusal`, or another answer given in place of one. Any other
 * cause says nothing: InvenTree's answer can fail the same checks as stored bytes.
 */
export function refusedForDamage(error: Error): boolean {
  return error instanceof StoredDataRefusal || error.cause instanceof StoredDataRefusal
}
