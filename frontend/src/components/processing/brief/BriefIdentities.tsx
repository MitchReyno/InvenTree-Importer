import type { BriefView } from '#/processing/brief-view'
import { BriefHeading, BriefMuted, BriefRow, BriefRows, BriefSection } from './brief-styles'

const HEADING = 'Examine’s identity'

/**
 * Examine's identities the session was pinned to, as Examine published them, and the lot's
 * current facts record.
 */
export function BriefIdentities({ view }: { view: BriefView }) {
  const entries = [...view.identities, ...view.lotFacts]
  if (entries.length === 0) {
    return null
  }
  return (
    <BriefSection>
      <BriefHeading>{HEADING}</BriefHeading>
      <BriefRows aria-label={HEADING}>
        {entries.map((entry) => (
          <BriefRow key={entry.proposal_id}>
            <span>
              {entry.kind === 'facts' && 'Facts: '}
              <b>{entry.proposal.summary}</b>
              {entry.stale && <BriefMuted> · stale</BriefMuted>}
            </span>
          </BriefRow>
        ))}
      </BriefRows>
    </BriefSection>
  )
}
