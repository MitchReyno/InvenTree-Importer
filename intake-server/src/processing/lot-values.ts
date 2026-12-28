import {
  givenFact,
  operatorFactValue,
  RELIED_VALUE_FIELDS,
  valueInForce,
  valueRef,
  type CaptureSnapshotDto,
  type ExamineFactsV1Dto,
  type ReliedField,
  type ValueInForce,
} from '@invimport/contracts'

/** A lot's latest facts record, current or stale. */
export interface LatestFacts {
  id: string
  messageId: string
  value: unknown
}

/** One of a lot's four facts in force, with the reference an output names when it uses it. */
export interface LotValue extends Omit<ValueInForce, 'field'> {
  field: ReliedField
  ref: string
}

export type LotValues = Readonly<Record<ReliedField, LotValue>>

/**
 * A lot's facts in force: the operator's, or else what its latest facts record says. Every
 * reference a brief gives, a publish checks and a change moves is worked out here, from the lot's
 * own values alone, so a stale record or a withdrawn estimate moves none.
 */
export function lotValues(
  capture: CaptureSnapshotDto,
  lotId: string,
  latest: LatestFacts | undefined,
): LotValues {
  const values = RELIED_VALUE_FIELDS.map((field) => {
    const inForce = valueInForce({
      field,
      agent: latest && givenFact(latest.id, latest.value as ExamineFactsV1Dto, field),
      operator: operatorFactValue(capture, lotId, field),
    })
    return [field, { ...inForce, field, ref: valueRef(lotId, field, inForce.value) }] as const
  })
  return Object.fromEntries(values) as unknown as LotValues
}
