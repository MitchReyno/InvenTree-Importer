import type { BriefView } from '#/processing/brief-view'
import { BriefHeading, BriefMuted, BriefRow, BriefRows, BriefSection } from './brief-styles'

type Dropped = BriefView['dropped'][number]

const HEADING = 'No longer in the identity'
const WITHHELD = {
  evidence_deleted: 'What it said is left out because its evidence was deleted',
  evidence_unchecked: 'What it said is left out because its evidence couldn’t be fully checked',
}
const FIELDS: Record<Dropped['fields'][number], string> = {
  mpn: 'MPN',
  manufacturer: 'manufacturer',
  aliases: 'other names',
  cross_references: 'cross-references',
  resolution: 'whether it was identified',
  match_notes: 'notes for matching',
}

/** What it said or, where that is withheld, the fields it gave and why it is. */
function amendmentText({ proposal, withheld, fields }: Dropped) {
  if (proposal) {
    return proposal.summary
  }
  const named = fields.map((field) => FIELDS[field]).join(', ')
  return `An amendment to ${named || 'the identity'}. ${WITHHELD[withheld ?? 'evidence_unchecked']}`
}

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
              <b>{amendmentText(entry)}</b>
              <BriefMuted> · stale</BriefMuted>
            </span>
          </BriefRow>
        ))}
      </BriefRows>
    </BriefSection>
  )
}
