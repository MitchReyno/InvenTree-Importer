import type { BriefEntryDto, SessionHistoryBriefDto } from '@invimport/contracts'
import { briefView } from '#/processing/brief-view'
import { BriefAsked } from './BriefAsked'
import { BriefDropped } from './BriefDropped'
import { BriefFacts } from './BriefFacts'
import { BriefIdentities } from './BriefIdentities'
import { BriefMatch } from './BriefMatch'
import { BriefObservations } from './BriefObservations'
import { BriefStageLists } from './BriefStageLists'
import { BriefStepGuidance } from './BriefStepGuidance'
import { BriefValues } from './BriefValues'
import { BriefHeading, BriefMuted, BriefRow, BriefRows, BriefSection } from './brief-styles'

type Evidence = Extract<BriefEntryDto, { kind: 'evidence' }>

const EVIDENCE = 'Evidence it may read itself'

/** A photo or document by its label and kind, with how many regions earlier stages read in it. */
function evidenceText(entry: Evidence) {
  const kind = entry.media_type === 'application/pdf' ? 'PDF' : 'photo'
  const regions = entry.regions.length
  const read = regions === 0 ? '' : ` · ${regions} ${regions === 1 ? 'region' : 'regions'} read`
  return `${entry.label ?? `Unlabelled ${kind}`} (${kind})${read}`
}

/**
 * What an opened brief shows: the operator's guidance for the step, what Examine found with each
 * correction to it, the lot's values, the operator's facts, the questions already asked and the evidence the session
 * may read.
 */
export function BriefContent({ item }: { item: SessionHistoryBriefDto }) {
  const { brief } = item
  const view = briefView(brief)

  const label = (versionId: string) =>
    view.evidence.find((entry) => entry.version_id === versionId)?.label ?? 'A photo'

  return (
    <>
      {view.batch && (
        <BriefSection>
          <BriefMuted>
            Batch “{view.batch.title}” · public web pages{' '}
            {view.batch.web.public_pages ? 'allowed' : 'off'}
          </BriefMuted>
        </BriefSection>
      )}
      <BriefStepGuidance guidance={view.stepGuidance} />
      <BriefIdentities view={view} />
      <BriefDropped view={view} lotId={brief.lot_id} />
      <BriefValues values={view.values} />
      <BriefObservations
        rows={view.observations}
        corrections={view.corrections}
        evidenceLabel={label}
      />
      <BriefFacts view={view} lotId={brief.lot_id} />
      <BriefStageLists view={view} evidenceLabel={label} />
      <BriefMatch view={view} lotId={brief.lot_id} />
      <BriefAsked asked={view.asked} />
      {view.evidence.length > 0 && (
        <BriefSection>
          <BriefHeading>{EVIDENCE}</BriefHeading>
          <BriefRows aria-label={EVIDENCE}>
            {view.evidence.map((entry) => (
              <BriefRow key={entry.version_id}>
                <span>{evidenceText(entry)}</span>
              </BriefRow>
            ))}
          </BriefRows>
        </BriefSection>
      )}
    </>
  )
}
