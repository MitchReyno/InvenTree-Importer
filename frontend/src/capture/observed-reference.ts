import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'

/** The batch's observed records that `include` accepts, as picker choices. */
export const observedChoices = (
  batch: CaptureSnapshotDto,
  include: (item: CaptureObservationDto) => boolean,
) =>
  batch.observations
    .filter(include)
    .map((item) => ({ value: item.id, label: `${item.label} (#${item.pk})` }))

/**
 * The record a picker's choice stands for, or null for an answer that isn't one. A record just
 * read is given as `read`, since the form's batch can be older than it.
 */
export function chosenReference<M extends CaptureObservationDto['model']>(
  batch: CaptureSnapshotDto,
  model: M,
  choice: string,
  read?: CaptureObservationDto,
) {
  const item = read ?? batch.observations.find(({ id }) => id === choice)
  return item
    ? {
        observation_id: item.id,
        target_context_id: item.target_context_id,
        model,
        pk: item.pk,
      }
    : null
}
