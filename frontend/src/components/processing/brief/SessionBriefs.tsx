import styled from 'styled-components'
import type { SessionHistoryBriefRefDto } from '@invimport/contracts'
import { EventTime } from '#/components/ui'
import type { HistoryContext } from '#/components/processing/history/HistoryLink'
import { HistoryText, HistoryTime } from '#/components/processing/history-row-styles'
import { briefRefSummary, briefSummaryId } from '#/processing/brief-view'
import { space } from '#/theme/generated/tokens'
import { BriefCard, BriefDisclosure, type BriefLoader } from './BriefCard'

type Props = {
  reference: SessionHistoryBriefRefDto
  context: HistoryContext
  load: BriefLoader
  lotLabel?: (lotId: string) => string
}

/**
 * What a session started from: its brief or, for one of several lots read whole, a card holding
 * each lot's own, so the page is the same whichever lot it was opened through.
 */
export function SessionBriefs({ reference, context, load, lotLabel }: Props) {
  if (!reference.lot_briefs) {
    return <BriefCard reference={reference} context={context} load={load} />
  }
  const { attempt_id, at, stage } = reference
  const summaryId = briefSummaryId(attempt_id)

  return (
    <BriefDisclosure id={`brief:${attempt_id}`} aria-labelledby={summaryId}>
      <summary id={summaryId}>
        <HistoryText>{briefRefSummary(reference)}</HistoryText>
        <HistoryTime>
          <EventTime at={at} clockOnly={context.daysShown} />
        </HistoryTime>
      </summary>
      <Lots>
        {reference.lot_briefs.map((lot) => (
          <li key={lot.job_id}>
            <BriefCard
              reference={{ attempt_id, at, stage, sections: lot.sections }}
              context={{ ...context, jobId: lot.job_id }}
              load={load}
              label={lotLabel?.(lot.lot_id) ?? 'Lot'}
            />
          </li>
        ))}
      </Lots>
    </BriefDisclosure>
  )
}

const Lots = styled.ul`
  display: grid;
  gap: ${space[3]};
  margin: 0;
  padding: 0 ${space[4]} ${space[4]};
  list-style: none;
`
