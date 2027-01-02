import styled from 'styled-components'
import { color, space, type, typeVar } from '#/theme/generated/tokens'
import { batchHref } from '#/navigation/batch-route'
import { Button, media, Pill, RelativeTime, Skeleton } from '#/components/ui'
import { BatchThumbnail } from './BatchThumbnail'
import { BatchCounts, BatchState, stageLine, type InboxBatch } from './batchState'
import { Card, CardTitle } from './Card'

/** The photo's column and least height; the card's text can make it a little taller. */
const PHOTO = { width: 200, height: 180 }
/** On a compact screen it is a narrow column about as tall as the card's text. */
const COMPACT_PHOTO = { width: 96, height: 260 }

/** Where the batch's work picks up: its questions, then its lots to check, then Capture. */
function resumeAction(batch: InboxBatch) {
  const questions = batch.workflow?.open_questions
  if (questions) {
    return {
      href: batchHref(batch.id, { tab: 'processing', step: 'overview' }),
      label: `Open ${questions} ${questions === 1 ? 'question' : 'questions'}`,
    }
  }
  if (batch.workflow?.lots) {
    const { lots, needs_review } = batch.workflow
    // Lots still to check come first, so Review opens filtered to them and counts those.
    const shown = needs_review > 0 ? needs_review : lots
    return {
      href: batchHref(
        batch.id,
        { tab: 'review', view: 'lots' },
        needs_review > 0 ? '?filter=needs_review' : '',
      ),
      label: `Review ${shown} ${shown === 1 ? 'lot' : 'lots'}`,
    }
  }
  return { href: batchHref(batch.id, { tab: 'capture' }), label: 'Continue Capture' }
}

/** The most recent batch, with what it needs next and the way back into it. */
export function ContinueCard({
  batch,
  enrichmentPending = false,
}: {
  batch: InboxBatch
  enrichmentPending?: boolean
}) {
  const resume = batch.workflow ? resumeAction(batch) : null
  const openHref = batchHref(batch.id, { tab: 'capture' })
  const lastActivity = (
    <Meta>
      Last activity <RelativeTime at={batch.updated_at} />
    </Meta>
  )

  return (
    <Body aria-labelledby="continue-title">
      <ContinueImage>
        <BatchThumbnail
          batchId={batch.id}
          thumbnail={batch.workflow?.thumbnail}
          box={PHOTO}
          compactBox={COMPACT_PHOTO}
          enlarge
          unreadable={batch.workflow === null}
        />
      </ContinueImage>
      <ContinueBody>
        <Eyebrow>Continue</Eyebrow>
        <CardTitle id="continue-title">{batch.title}</CardTitle>
        {batch.workflow ? (
          <>
            <Row>
              {batch.workflow.open_questions > 0 && (
                <Pill status="needs-answer">{batch.workflow.open_questions} need you</Pill>
              )}
              {batch.workflow.active_jobs > 0 && <Pill status="processing">Processing</Pill>}
              {lastActivity}
            </Row>
            <BatchCounts workflow={batch.workflow} />
            {stageLine(batch.workflow) && <Meta>{stageLine(batch.workflow)}</Meta>}
          </>
        ) : (
          <>
            <Row>
              <BatchState workflow={batch.workflow} />
              {lastActivity}
            </Row>
            {batch.workflow === null && (
              <Meta>Its saved records can’t be read, so what it needs next isn’t known.</Meta>
            )}
            {enrichmentPending && <Skeleton width="14rem" height="1rem" />}
          </>
        )}
        <Actions>
          <Button as="a" href={openHref} variant={resume ? 'ghost' : 'primary'}>
            Open batch
          </Button>
          {resume ? (
            <Button as="a" href={resume.href} variant="primary">
              {resume.label}
            </Button>
          ) : (
            enrichmentPending && <Skeleton width="9rem" height="2rem" />
          )}
          {batch.workflow && batch.workflow.ready > 0 && resume?.label.startsWith('Open') && (
            // `ready` counts reviewed lots with nothing blocking and not yet approved: Ready to add.
            <Button as="a" href={batchHref(batch.id, { tab: 'changes', view: 'ready' })}>
              Add {batch.workflow.ready} ready {batch.workflow.ready === 1 ? 'lot' : 'lots'}
            </Button>
          )}
        </Actions>
      </ContinueBody>
    </Body>
  )
}

const Body = styled(Card)`
  display: grid;
  grid-template-columns: ${PHOTO.width}px minmax(0, 1fr);
  overflow: hidden;
  padding: 0;
  ${media.compact} {
    grid-template-columns: ${COMPACT_PHOTO.width}px minmax(0, 1fr);
  }
`

/** The batch's first photo, flush to the card's edge. */
const ContinueImage = styled.div`
  --thumbnail-width: 100%;
  --thumbnail-height: 100%;
  min-height: ${PHOTO.height}px;
  > div {
    border: 0;
    border-radius: 0;
  }
  ${media.compact} {
    min-height: 0;
  }
`

const ContinueBody = styled.div`
  display: grid;
  align-content: center;
  gap: ${space[5]};
  min-width: 0;
  padding: ${space[8]} ${space[9]};
`

const Eyebrow = styled.span`
  ${type.label}
  color: ${color.muted};
`

const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const Meta = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
