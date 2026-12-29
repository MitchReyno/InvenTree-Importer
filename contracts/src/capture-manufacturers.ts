import type { CaptureEditDto, CaptureObservationDto, CaptureSnapshotDto } from './capture.ts'

/**
 * The manufacturers the batch has read that a name could mean, each as last read under it.
 * InvenTree can hold names that differ only in case, so there may be several, and only the operator
 * can choose. A name a company was read under still means it after a rename, so a later read never
 * takes a company away from an answer being saved.
 */
export function manufacturersNamed(
  capture: Pick<CaptureSnapshotDto, 'observations'>,
  name: string,
): CaptureObservationDto[] {
  // The browser's locale could differ from the server's, which must agree with it.
  const key = name.trim().toLowerCase()
  const named = capture.observations.filter(
    ({ model, label, mapping }) =>
      model === 'company' &&
      mapping?.kind === 'company' &&
      mapping.manufacturer &&
      label.trim().toLowerCase() === key,
  )
  return [...new Map(named.map((item) => [item.pk, item])).values()]
}

/** The manufacturer an edit gives a Part, if it gives one. */
export function editedManufacturer(change: CaptureEditDto['change']) {
  const record = change.kind === 'catalogue_draft' && change.op === 'create' ? change.then : change
  if (record?.kind === 'record') {
    return record.operation.op === 'set_mpn' ? record.operation.company : undefined
  }
  if (change.kind === 'start_part') {
    return change.spec?.manufacturer?.company
  }
  return change.kind === 'part' && change.choice?.mode === 'create'
    ? change.choice.spec.manufacturer?.company
    : undefined
}
