import type { CaptureSnapshotDto } from '@invimport/contracts'

/**
 * `next` with any record this page has read that `next` was too early to hold. The server never
 * removes an observation, so one missing from a batch means the batch was read before it.
 */
export function withKeptReads(
  next: CaptureSnapshotDto,
  shown: CaptureSnapshotDto | null | undefined,
): CaptureSnapshotDto {
  if (shown?.id !== next.id || shown.target_context_id !== next.target_context_id) {
    return next
  }
  const held = new Set(next.observations.map((item) => item.id))
  const missing = shown.observations.filter((item) => !held.has(item.id))
  return missing.length ? { ...next, observations: [...next.observations, ...missing] } : next
}
