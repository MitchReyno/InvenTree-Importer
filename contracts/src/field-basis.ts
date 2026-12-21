import type { AskingField } from './field-questions.ts'
import type { LotField } from './lot-fields.ts'
import { sha256Hex } from './sha256.ts'
import { keySortedJson } from './sources-summary.ts'

/** The asked steps a basis covers, by field: each step as its question shows it. */
export type AskedSteps = Partial<Record<AskingField, unknown>>

const IDENTITY: readonly AskingField[] = ['mpn', 'manufacturer']

/** The value and proposal a field's basis names, or null when the model has no such field. */
function given(fields: readonly LotField[], field: AskingField) {
  const found = fields.find((item) => item.key === field)
  return found ? { value: found.value, proposal_id: found.proposal_id } : null
}

/**
 * The basis a field's question is shown with, as 64 hex characters. A stock field's covers the
 * proposal its value and alternatives came from, and its step. An MPN or manufacturer question's
 * is the identity basis: both fields' values and proposals, whether or not each is asked, and
 * each asked step, since an identity answer writes both. The client echoes it and never builds it.
 */
export function fieldBasis(
  lotId: string,
  fields: readonly LotField[],
  field: AskingField,
  steps: AskedSteps,
): string {
  const basis = IDENTITY.includes(field)
    ? {
        lot_id: lotId,
        identity: Object.fromEntries(IDENTITY.map((name) => [name, given(fields, name)])),
        steps: Object.fromEntries(IDENTITY.map((name) => [name, steps[name] ?? null])),
      }
    : {
        lot_id: lotId,
        field,
        proposal_id: fields.find((item) => item.key === field)?.proposal_id ?? null,
        step: steps[field] ?? null,
      }
  return sha256Hex(keySortedJson(basis))
}
