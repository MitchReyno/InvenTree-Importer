import type { BriefView } from '#/processing/brief-view'
import { BriefHeading, BriefMuted, BriefRow, BriefRows, BriefSection } from './brief-styles'

const HEADING = 'No longer in the identity'
const WITHHELD = 'An amendment whose evidence was deleted'

/** Research's amendments that went stale, so the lot's identity goes on without them. */
export function BriefDropped({ view }: { view: BriefView }) {
  if (view.dropped.length === 0) {
    return null
  }
  return (
    <BriefSection>
      <BriefHeading>{HEADING}</BriefHeading>
      <BriefRows aria-label={HEADING}>
        {view.dropped.map((entry) => (
          <BriefRow key={entry.proposal_id}>
            <span>
              <b>{entry.proposal?.summary ?? WITHHELD}</b>
              <BriefMuted> · stale</BriefMuted>
            </span>
          </BriefRow>
        ))}
      </BriefRows>
    </BriefSection>
  )
}
