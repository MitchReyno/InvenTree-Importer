import styled from 'styled-components'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { batchHref } from '#/navigation/batch-route'
import { media, hoverTransition, RelativeTime, Skeleton } from '#/components/ui'
import { BatchThumbnail } from './BatchThumbnail'
import { AddedBar, BatchState, evidenceLine, stageLine, type InboxBatch } from './batchState'

const THUMBNAIL = { width: 72, height: 54 }

/** One batch in the list: its photo, title, lots and last activity, and its state. */
export function BatchRow({
  batch,
  enrichmentPending = false,
}: {
  batch: InboxBatch
  enrichmentPending?: boolean
}) {
  const stage = batch.workflow ? stageLine(batch.workflow) : null
  const files = batch.workflow ? evidenceLine(batch.workflow) : null
  const duplicates = batch.workflow?.possible_duplicates ?? 0
  return (
    <Link
      href={batchHref(batch.id, { tab: 'capture' })}
      aria-label={batch.title}
      aria-describedby={`${batch.id}-meta ${batch.id}-state`}
    >
      <BatchThumbnail
        batchId={batch.id}
        thumbnail={batch.workflow?.thumbnail}
        box={THUMBNAIL}
        unreadable={batch.workflow === null}
      />
      <RowText>
        <strong aria-hidden="true">{batch.title}</strong>
        <Meta id={`${batch.id}-meta`}>
          {batch.archived ? 'Archived · ' : ''}
          {stage
            ? `${stage} · `
            : batch.workflow
              ? `${batch.workflow.lots} ${batch.workflow.lots === 1 ? 'lot' : 'lots'} · `
              : ''}
          <RelativeTime at={batch.updated_at} />
        </Meta>
      </RowText>
      <RowState id={`${batch.id}-state`}>
        {enrichmentPending && batch.workflow === undefined ? (
          <Skeleton width="6rem" height="1rem" />
        ) : (
          <BatchState workflow={batch.workflow} />
        )}
        {files && <Meta>{files}</Meta>}
        {duplicates > 0 && (
          <Meta>
            {duplicates} {duplicates === 1 ? 'possible duplicate' : 'possible duplicates'}
          </Meta>
        )}
        <AddedBar workflow={batch.workflow} />
      </RowState>
    </Link>
  )
}

/** The whole row opens the batch; its title names the link and the rest describes it. */
const Link = styled.a`
  --thumbnail-width: ${THUMBNAIL.width}px;
  --thumbnail-height: ${THUMBNAIL.height}px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: ${space[7]};
  padding: ${space[6]} ${space[7]};
  color: inherit;
  text-decoration: none;
  ${hoverTransition}
  &:hover {
    background: ${color.surface2};
  }
  strong {
    overflow-wrap: anywhere;
  }
  ${media.compact} {
    grid-template-columns: auto minmax(0, 1fr);
    > :last-child {
      grid-column: 2;
      justify-items: start;
    }
  }
`

const RowText = styled.span`
  display: grid;
  gap: ${space[1]};
  min-width: 0;
`

const RowState = styled.span`
  display: grid;
  justify-items: end;
  gap: ${space[3]};
`

const Meta = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
