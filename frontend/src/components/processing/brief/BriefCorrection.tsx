import type { BriefEntryDto } from '@invimport/contracts'
import { EventTime, VisuallyHidden } from '#/components/ui'
import { readingText } from '#/processing/brief-view'
import { BriefMuted, BriefRow, Reading, Was, Yours } from './brief-styles'

type Correction = Extract<BriefEntryDto, { kind: 'correction' }>

/**
 * One correction to a reading: the earlier reading struck through where it was kept, the reading it
 * became, and who made it when: "✎ Your correction", or the agent revising its own reading.
 */
export function BriefCorrection({ correction }: { correction: Correction }) {
  const mine = correction.source === 'human'
  const Maker = mine ? Yours : BriefMuted

  return (
    <BriefRow>
      <span>
        {correction.before ? (
          <>
            <VisuallyHidden>Previous reading: </VisuallyHidden>
            <Was>{readingText(correction.before)}</Was> <span aria-hidden="true">→</span>{' '}
          </>
        ) : (
          <BriefMuted>Earlier reading not kept · </BriefMuted>
        )}
        <VisuallyHidden>Corrected to: </VisuallyHidden>
        <Reading>{readingText(correction.after)}</Reading>
      </span>
      <Maker>
        {mine ? (
          <>
            <span aria-hidden="true">✎</span> Your correction
          </>
        ) : (
          'The agent’s correction'
        )}
        {correction.corrected_at && (
          <>
            {' · '}
            <EventTime at={correction.corrected_at} />
          </>
        )}
      </Maker>
    </BriefRow>
  )
}
