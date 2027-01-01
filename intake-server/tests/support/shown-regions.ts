// What a batch showed of the regions an edit moves or marks, which Review sends with it.
import { shownRegion, type CaptureEvidenceObservationDto } from '@invimport/contracts'

const SHOWN_ON = new Set(['observation_move', 'observation_same_item', 'observation_suggestion'])

/** The edit as Review sends it, chosen while the batch showed these observations. */
export function chosenOn(
  observations: readonly CaptureEvidenceObservationDto[],
  change: Record<string, unknown>,
): Record<string, unknown> {
  const { kind, observation_id: id, same_as: other } = change
  const moves = kind !== 'observation_suggestion' || (change.decision === 'accept' && change.lot_id)
  if (!SHOWN_ON.has(String(kind)) || !moves) {
    return change
  }
  // A region the batch doesn't show can't be chosen; one that never existed is sent alone.
  const shown = (region: unknown) =>
    shownRegion(observations, String(region)) ?? { lot_id: null, group: [region] }
  return {
    ...change,
    shown: shown(id),
    ...(kind === 'observation_same_item' ? { same_as_shown: other ? shown(other) : null } : {}),
  }
}
