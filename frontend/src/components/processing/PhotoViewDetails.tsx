import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { DebugDetails, EnlargeButton, PhotoStage } from '#/components/ui'
import { containSizes, photoViewImage } from '#/media/images'
import { CropFallback } from './figures/CropFallback'
import { ENTRY_CROP, EntryCrop, Muted } from './history-styles'
import type { HistoryContext } from './history/HistoryLink'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'photo_view' }>

/** The region recut from its page, with the size, region and, in debug mode, digest it was sent at. */
export function PhotoViewDetails({
  details,
  context,
}: {
  details: Details
  context: HistoryContext
}) {
  const { view, crop } = details
  const alt = `${view.region ? 'Region' : 'Page'} sent to the agent, recut from the page`
  return (
    <>
      {crop ? (
        <EntryCrop>
          <EnlargeButton image={photoViewImage(context, view.delivered, crop, 'zoom')} alt={alt}>
            <PhotoStage
              image={photoViewImage(
                context,
                view.delivered,
                crop,
                'card',
                containSizes(ENTRY_CROP, view.delivered),
              )}
              alt={alt}
              fit="contain"
              fallback={<CropFallback />}
            />
          </EnlargeButton>
        </EntryCrop>
      ) : (
        <Muted>The photo was removed, so the region can’t be recut.</Muted>
      )}
      <p>
        Sent {view.delivered.width} × {view.delivered.height}
        {view.region
          ? `, region ${view.region.width} × ${view.region.height} at ${view.region.x}, ${view.region.y}`
          : ', the whole page'}
        {view.page > 1 && ` of page ${view.page}`}. Recut from the page, so not the exact bytes
        sent.
      </p>
      <DebugDetails
        label="Photo view"
        rows={[{ label: 'Sent SHA-256', value: view.delivered.sha256 }]}
      />
    </>
  )
}
