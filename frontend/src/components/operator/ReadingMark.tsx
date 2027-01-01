import type { ReactNode } from 'react'
import type { ConfidenceDto, SourceKindDto } from '@invimport/contracts'
import { ConfidenceMark } from '#/components/ui'
import { readingTitle } from '#/operator/value-evidence'

type ReadingMarkProps = {
  readings: { confidence?: ConfidenceDto; source_kind?: SourceKindDto }
  /** The operator entered or corrected the reading. */
  operator: boolean
  /** The source chip a reading without a level, or the operator's own, keeps. */
  chip: ReactNode
}

/**
 * How sure Examine was of a reading: its mark and word. A reading has no sources half, as it is
 * read from its own crop. The operator's reading, and one retained without a level, keep the chip.
 */
export function ReadingMark({ readings, operator, chip }: ReadingMarkProps) {
  if (operator || !readings.confidence) {
    return chip
  }
  return <ConfidenceMark level={readings.confidence} title={readingTitle(readings)} />
}
