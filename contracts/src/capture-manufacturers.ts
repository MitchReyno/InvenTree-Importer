import type { CaptureEditDto, CaptureObservationDto, CaptureSnapshotDto } from './capture.ts'

/**
 * The manufacturers the batch has read that a name could mean, each as last read. InvenTree can
 * hold names that differ only in case, so there may be several, and only the operator can choose.
 */
export function manufacturersNamed(
  capture: Pick<CaptureSnapshotDto, 'observations'>,
  name: string,
): CaptureObservationDto[] {
  const key = name.trim().toLowerCase()
  const latest = new Map(
    capture.observations.filter((item) => item.model === 'company').map((item) => [item.pk, item]),
  )
  return [...latest.values()].filter(
    ({ label, mapping }) =>
      mapping?.kind === 'company' && mapping.manufacturer && label.trim().toLowerCase() === key,
  )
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
