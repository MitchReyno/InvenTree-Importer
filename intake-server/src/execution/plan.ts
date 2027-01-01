import { Id, PositivePk } from '@invimport/contracts'

export function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !new RegExp(Id.pattern!).test(value)) {
    throw new Error('invalid_executor_id')
  }
}

export function pk(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !new RegExp(PositivePk.pattern!).test(value) ||
    BigInt(value) > 9223372036854775807n
  ) {
    throw new Error('invalid_stock_pk')
  }
}

/** Freezes the ORIGINAL keys, never a run ID or generated replacement source. */
export function contributionBarcode(originalSourceKey: string, contributionKey: string): string {
  id(originalSourceKey)
  id(contributionKey)
  return `bi1:${originalSourceKey}:${contributionKey}`
}
