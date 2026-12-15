import styled from 'styled-components'

import {
  Banner,
  groundBehindOnField,
  Heading,
  HelpButton,
  Link,
  Paragraph,
  ReadState,
} from '#/components/ui'
import { useRetainedPollInterval, useServerScope } from '#/context'
import { mediaDisplayLabels } from '#/media/identity-labels'
import type { MediaClient } from '#/media/types'
import { batchHref } from '#/navigation/batch-route'
import type { DirtyReport } from '#/navigation/unsaved-changes'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { space } from '#/theme/generated/tokens'

import { ImagesReview, type ImagesReviewClient } from './ImagesReview'
import { ProcessingImageCard } from './ProcessingImageCard'
import { ProcessingImagesSkeleton } from './ProcessingImagesSkeleton'

type Props = {
  batchId: string
  client?: MediaClient
  /** The Images review read and session chat; absent where this setup has none. */
  processing?: Partial<ImagesReviewClient>
  lotLabel?: (lotId: string) => string | undefined
  /** Why the review sends nothing, such as an archived batch. */
  closedReason?: string
  onDirtyChange?: DirtyReport
}

export function ProcessingImages({
  batchId,
  client,
  processing,
  lotLabel,
  closedReason,
  onDirtyChange,
}: Props) {
  const scope = useServerScope()
  const interval = useRetainedPollInterval()
  const mediaKey = serverQueryKey(scope, 'media', batchId)
  const fresh = useFreshRead({
    queryKey: mediaKey,
    queryFn: () => client!.snapshot(batchId),
    enabled: client !== undefined,
    refetchInterval: interval,
  })
  const query = fresh.query
  const unavailable = query.isError || query.fetchStatus === 'paused'
  const labels = query.data
    ? mediaDisplayLabels(query.data.evidence, query.data.removed)
    : undefined
  const readImages = processing?.images
  const review = readImages && (
    <ImagesReview
      batchId={batchId}
      processing={{ images: readImages, chat: processing.chat }}
      media={client ? { client } : undefined}
      lotLabel={lotLabel}
      closedReason={closedReason}
      onDirtyChange={onDirtyChange}
    />
  )
  if (!client) {
    return (
      <>
        {review}
        <Banner tone="plain">Retained media is not configured for this application.</Banner>
      </>
    )
  }
  return (
    <Outputs aria-label="Retained image outputs">
      {review}
      <TitleRow>
        <Heading>Originals and documentary crops</Heading>
        <HelpButton
          label="About image outputs"
          explanation="Check these saved images before choosing attachments. Preparing a crop does not approve it for inventory."
        />
      </TitleRow>
      <Link href={batchHref(batchId, { tab: 'capture' })}>
        Add evidence or prepare another crop in Capture
      </Link>
      <ReadState
        phase={fresh.phase}
        hasData={query.data !== undefined}
        skeleton={<ProcessingImagesSkeleton />}
        failure={
          <div role="alert">
            <Banner tone="bad">
              Current media status is unavailable. Any displayed outputs are the last retained
              snapshot.
            </Banner>
          </div>
        }
      >
        {query.data?.evidence.length === 0 && !unavailable && (
          <Paragraph>No retained images or documents yet.</Paragraph>
        )}
        <Gallery>
          {query.data?.evidence.map((source) => (
            <ProcessingImageCard
              key={source.id}
              batchId={batchId}
              source={source}
              labels={labels}
              unavailable={unavailable}
            />
          ))}
        </Gallery>
      </ReadState>
    </Outputs>
  )
}

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  margin-bottom: ${space[6]};
  ${Heading} {
    margin: 0;
  }
`

const Gallery = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
  gap: ${space[8]};
  margin-top: ${space[7]};
  overflow-wrap: anywhere;
`
/** These outputs sit directly on the step page, so their text takes one ground backing. */
const Outputs = styled.section`
  ${groundBehindOnField}
`
