import type {
  EvidenceReadingsDto,
  EvidenceRegionDto,
  ProcessingFieldDto,
} from '@invimport/contracts'

/** What one edit changed of an observation; a part it left alone is absent. */
export interface ObservationCorrection {
  /** The reading before and after, when it changed. */
  reading?: { before: EvidenceReadingsDto; after: EvidenceReadingsDto }
  /** The region on its page before and after, when it moved. */
  region?: { before: EvidenceRegionDto; after: EvidenceRegionDto }
  /** How many items it shows before and after, when that changed. */
  count?: { before: number | null; after: number | null }
  /** Same-item marks one edit set or cleared, this observation's first. */
  sameItem?: readonly { observationId: string; before: string | null; after: string | null }[]
  /** The lot it joined, when it had none before. */
  joined?: string
}

/**
 * Whether the correction leaves its lot's identity as it was: only a count or a same-item mark
 * changed. It must name the parts `observationContentSql` digests, so the stale write and the
 * basis check agree. A join changes the lot's observation set, which is a regroup's to stale.
 */
export function leavesIdentity(correction: ObservationCorrection) {
  return (
    correction.reading === undefined &&
    correction.region === undefined &&
    correction.joined === undefined
  )
}

/** The fields and reason one session is told of a correction with. */
export function correctionTold(told: {
  bySession: boolean
  toLead: boolean
  identityStands: boolean
}): { fields: ProcessingFieldDto[]; reason: string } {
  if (told.identityStands) {
    // Only the operator marks observations as the same item.
    const corrected = told.bySession
      ? 'Examine revised an observation’s count'
      : 'The operator corrected an observation’s count (or same-item mark)'
    return {
      fields: ['quantity'],
      reason: told.toLead
        ? `${corrected}, which doesn’t change what its lot is; publish the lot’s facts again.`
        : `${corrected} that this lot’s work relied on; revise what relied on it.`,
    }
  }
  const fields: ProcessingFieldDto[] = ['markings', 'identity']
  if (told.bySession) {
    return {
      fields,
      reason:
        'Examine revised an observation’s reading; revise what relied on its earlier reading.',
    }
  }
  return {
    fields,
    reason: told.toLead
      ? 'The operator corrected an observation’s reading; look at its lot again.'
      : 'The operator corrected a reading this lot relies on; revise what relied on it.',
  }
}
