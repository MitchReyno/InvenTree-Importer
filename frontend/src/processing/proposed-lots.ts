import type { CaptureSnapshotDto, OperatorReviewDto } from '@invimport/contracts'

import { coverSizes, observationImage, type ImageAttributes } from '#/media/images'
import { tileFit } from '#/media/photo-frame'
import { batchHref } from '#/navigation/batch-route'

export type ProposedLotState = 'approved' | 'ready' | 'to_review' | 'changed' | 'blocked'

export type ProposedLot = {
  id: string
  label: string
  state: ProposedLotState
  href: string
  /** Who formed the lot: the Examine lead session, or the operator. */
  origin?: 'agent' | 'operator'
  /** An AI lot the operator has changed; the lead session now only suggests for it. */
  edited?: boolean
  /** Observation crops, sized for the glance's 44 × 34 cover thumbnail. */
  crops?: ImageAttributes[]
  /** The lot's active observations of any kind, pixel regions and document lines alike. */
  observations?: number
  /** Observations the lead session suggested for this lot, awaiting the operator. */
  suggestions?: number
  /** The lot's latest agent status line, as "Step · line". */
  status?: string
}

function lotState(review: OperatorReviewDto | undefined, lotId: string): ProposedLotState {
  const lot = review?.lots.find((item) => item.lot_id === lotId)
  if (!lot) {
    return 'to_review'
  }
  if (lot.approved) {
    return 'approved'
  }
  if (lot.issues.some((issue) => issue.severity === 'blocking' && !issue.disposition)) {
    return 'blocked'
  }
  if (lot.review_state === 'changed_after_review') {
    return 'changed'
  }

  return lot.review_state === 'reviewed' ? 'ready' : 'to_review'
}

type CaptureLot = CaptureSnapshotDto['lots'][number]

/** The Capture glance's lot thumbnail box. */
export const GLANCE_THUMB = { width: 44, height: 34 }

/** The lot's pixel observation crops, sized for a thumbnail box: to cover it, or no wider when fitted. */
export function lotCrops(
  batch: CaptureSnapshotDto,
  lot: CaptureLot,
  box: { width: number; height: number },
): ImageAttributes[] {
  const members = new Set(lot.evidence_observation_ids ?? [])
  return (batch.evidence_observations ?? []).flatMap((observation) =>
    members.has(observation.id) && observation.region.kind === 'pixels'
      ? [
          observationImage(
            batch.id,
            { ...observation, region: observation.region },
            'thumbnail',
            // A fitted region is drawn no wider than its tile.
            tileFit(observation.region, box) === 'cover'
              ? coverSizes(box, observation.region)
              : `${box.width}px`,
          ),
        ]
      : [],
  )
}

/** The batch's active lots for the Capture glance, including the lead session's live lots. */
export function proposedLots(
  batch: CaptureSnapshotDto,
  review: OperatorReviewDto | undefined,
  retiredLotIds: ReadonlySet<string>,
): ProposedLot[] {
  return batch.lots
    .filter((lot) => !lot.retired && !retiredLotIds.has(lot.id))
    .map((lot) => {
      const members = new Set(lot.evidence_observation_ids ?? [])
      const observations = batch.evidence_observations ?? []
      const crops = lotCrops(batch, lot, GLANCE_THUMB)
      const suggestions = observations.filter((observation) =>
        observation.suggested_lot_ids.includes(lot.id),
      ).length
      const active = observations.filter(
        (observation) => members.has(observation.id) && observation.status === 'active',
      ).length
      const base = {
        id: lot.id,
        label: lot.label,
        state: lotState(review, lot.id),
        href: batchHref(batch.id, { tab: 'review', view: 'lots', lotId: lot.id }),
      }
      // Operator lots without observations keep their earlier shape.
      if (lot.origin !== 'agent' && !active && !crops.length && !suggestions) {
        return base
      }
      return {
        ...base,
        origin: lot.origin === 'agent' ? ('agent' as const) : ('operator' as const),
        edited: lot.operator_edited === true,
        crops,
        observations: active,
        suggestions,
      }
    })
}
