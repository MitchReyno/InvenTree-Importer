import styled from 'styled-components'
import { breakpoint, color, radius } from '#/theme/generated/tokens'
import type { InboxWorkflowDto } from '@invimport/contracts'
import { belowCondition, EnlargeButton, LoadingImage } from '#/components/ui'
import { coverSizes, previewImage } from '#/media/images'
import { useKeyedState } from '#/media/useKeyedState'
import type { Size } from '#/media/photo-frame'

export function BatchThumbnail({
  batchId,
  thumbnail,
  box,
  compactBox = box,
  enlarge = false,
  unreadable = false,
}: {
  batchId: string
  thumbnail?: InboxWorkflowDto['thumbnail']
  /** The box the photo covers, in CSS pixels; the parent sets it as `--thumbnail-*`. */
  box: Size
  /** Its box on a compact screen, when that differs. */
  compactBox?: Size
  /** Whether the photo opens larger; not inside a row that is a link. */
  enlarge?: boolean
  /** The batch's records can't be read, so whether it has a photo isn't known. */
  unreadable?: boolean
}) {
  const [failed, setFailed] = useKeyedState(thumbnail?.preview_id ?? '', false)
  const unavailable = unreadable || Boolean(thumbnail)
  const sizes =
    thumbnail &&
    `${belowCondition(breakpoint.compact)} ${coverSizes(compactBox, thumbnail)}, ${coverSizes(box, thumbnail)}`
  const photo = thumbnail && sizes && !failed && (
    <LoadingImage
      {...previewImage(batchId, thumbnail, 'thumbnail', sizes)}
      alt={thumbnail.label}
      loading="lazy"
      onError={() => setFailed(() => true)}
    />
  )
  return (
    <Frame>
      {photo ? (
        enlarge ? (
          <EnlargeButton image={previewImage(batchId, thumbnail, 'zoom')} alt={thumbnail.label}>
            {photo}
          </EnlargeButton>
        ) : (
          photo
        )
      ) : (
        // No photo yet, or one that can't be shown: a quiet glyph that still says which.
        <span role="img" aria-label={unavailable ? 'Preview unavailable' : 'No photos yet'}>
          {unavailable ? '⊘' : '✎'}
        </span>
      )}
    </Frame>
  )
}

const Frame = styled.div`
  width: var(--thumbnail-width);
  height: var(--thumbnail-height);
  flex-shrink: 0;
  border: 1px solid ${color.line};
  border-radius: ${radius.thumb};
  background: ${color.photoStage};
  overflow: hidden;
  display: grid;
  place-items: center;
  color: ${color.muted};
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`
