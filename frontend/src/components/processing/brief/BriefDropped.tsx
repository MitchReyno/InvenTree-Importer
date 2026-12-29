import type { BriefView } from '#/processing/brief-view'
import { STALE_REASON } from '#/processing/examine-fields'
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

/** The part it named, as its summary may not say. */
function identifiers({ mpn, manufacturer }: NonNullable<Dropped['proposal']>) {
  return [mpn && `MPN ${mpn}`, manufacturer && `manufacturer ${manufacturer}`]
    .filter(Boolean)
    .join(', ')
}

/** What it said or, where that is withheld, the fields it gave and why it is. */
function amendmentText({ proposal, withheld, fields }: Dropped) {
  if (proposal) {
    const named = identifiers(proposal)
    return named ? `${proposal.summary} (${named})` : proposal.summary
  }
  const named = fields.map((field) => FIELDS[field]).join(', ')
  return `An amendment to ${named || 'the identity'}. ${WITHHELD[withheld ?? 'evidence_unchecked']}`
}

/** Research's amendments that went stale, so the lot's identity goes on without them. */
export function BriefDropped({ view, lotId }: { view: BriefView; lotId: string | null }) {
  if (view.dropped.length === 0) {
    return null
  }

  const lotLabel = (id: string) =>
    view.lots.find((lot) => lot.lot_id === id)?.label ?? (id === lotId ? 'This lot' : 'A lot')

  return (
    <BriefSection>
      <BriefHeading>{HEADING}</BriefHeading>
      <BriefRows aria-label={HEADING}>
        {view.dropped.map((entry) => (
          <BriefRow key={entry.proposal_id}>
            <span>
              {lotLabel(entry.lot_id)} · <b>{amendmentText(entry)}</b>
              <BriefMuted> · stale because {STALE_REASON[entry.stale_reason]}</BriefMuted>
            </span>
          </BriefRow>
        ))}
      </BriefRows>
    </BriefSection>
  )
}
