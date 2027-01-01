import type { CaptureEditDto, FieldAnswerDto } from '@invimport/contracts'

/**
 * What a save asks for, equal for a retry of the same input. An answer names the question it was
 * shown by its basis, so a newer batch's revision doesn't make it another answer. `given` is all
 * the operator answered, for an answer whose request may hold only part of it. The ID of a draft
 * being made is chosen for each request, not by the operator.
 */
export function askedFor(request: CaptureEditDto | FieldAnswerDto, given?: string): string {
  if (!('change' in request)) {
    return JSON.stringify({ ...request, expected_capture_revision: undefined })
  }
  const { change, field_basis: basis } = request
  if (given !== undefined) {
    return JSON.stringify([basis?.lot_id, basis?.basis, given])
  }
  const asked = JSON.stringify(request)
  if (change.kind !== 'catalogue_draft' || change.op !== 'create') {
    return asked
  }
  return change.drafts.reduce(
    (text, { draft_id: id }, index) => text.replaceAll(id, `draft ${index}`),
    asked,
  )
}
