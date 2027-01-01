import type { CaptureEditDto, FieldAnswerDto } from '@invimport/contracts'

/**
 * What a save asks for, equal for a retry of the same input. An answer names the question it was
 * shown by its basis, so a newer batch's revision doesn't make it another answer. The ID of a draft
 * being made is chosen for each request, not by the operator.
 */
export function askedFor(request: CaptureEditDto | FieldAnswerDto): string {
  if (!('change' in request)) {
    return JSON.stringify({ ...request, expected_capture_revision: undefined })
  }
  const { change, field_basis: basis } = request
  const asked = JSON.stringify(basis ? { ...request, expected_revision: undefined } : request)
  if (change.kind !== 'catalogue_draft' || change.op !== 'create') {
    return asked
  }
  return change.drafts.reduce(
    (text, { draft_id: id }, index) => text.replaceAll(id, `draft ${index}`),
    asked,
  )
}
