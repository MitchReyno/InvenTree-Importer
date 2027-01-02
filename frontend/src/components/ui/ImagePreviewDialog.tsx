import { useRef, useState, type SyntheticEvent } from 'react'
import styled from 'styled-components'
import type { ImageAttributes } from '#/media/images'
import { fittedStage, type Size } from '#/media/photo-frame'
import { pixelBox, requestZoom } from '#/media/zoom'
import { color, radius, ring, space } from '#/theme/generated/tokens'
import { Dialog } from './Dialog'
import { LoadingImage } from './LoadingImage'
import { PanZoomStage, type PanZoomHandle } from './PanZoomStage'
import { ZoomTools } from './ZoomTools'

type ImagePreviewDialogProps = {
  /** Every size worth zooming into; the dialog sets its own `sizes`. */
  image: ImageAttributes
  /** What the image shows, which titles the dialog. */
  alt: string
  onClose: () => void
}

/** Zoom as a scale of the fitted image; the buttons step between these levels. */
const ZOOM_LEVELS = [1, 1.5, 2, 3, 4]
const ZOOM_RANGE = { min: ZOOM_LEVELS[0], max: ZOOM_LEVELS[ZOOM_LEVELS.length - 1] }
/** A tiny region is enlarged this far at Fit; past it there is only blur. */
const MAX_FIT_ENLARGEMENT = 4
const STAGE_HEIGHT = 'min(72vh, 900px)'

/** One image, as large as fits, with zoom and pan. */
export function ImagePreviewDialog({ image, alt, onClose }: ImagePreviewDialogProps) {
  const stage = useRef<PanZoomHandle>(null)
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 })
  const [shown, setShown] = useState(ZOOM_RANGE.min)
  const [settled, setSettled] = useState(ZOOM_RANGE.min)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  // `kept`: a sharper size failed, so the image stays on the one that loaded.
  const [outcome, setOutcome] = useState<'kept' | 'failed' | null>(null)
  const content = pixelBox(
    fittedStage(stageSize, image.width / image.height, image.width * MAX_FIT_ENLARGEMENT),
  )
  const sized = content && {
    ...image,
    sizes: `${Math.ceil(content.width * requestZoom(settled))}px`,
  }

  function handleLoad(event: SyntheticEvent<HTMLImageElement>) {
    setLoadedSrc(event.currentTarget.currentSrc || event.currentTarget.src)
  }

  function handleError() {
    setOutcome(loadedSrc !== null && outcome === null ? 'kept' : 'failed')
  }

  return (
    <Dialog wide title={alt} onClose={onClose}>
      <Frame>
        <Stage
          ref={stage}
          role="group"
          tabIndex={0}
          label="Image; pinch or ctrl+scroll to zoom, scroll or drag to move"
          range={ZOOM_RANGE}
          levels={ZOOM_LEVELS}
          content={content}
          contentKey={image.src}
          disabled={outcome === 'failed'}
          onResize={setStageSize}
          onZoom={setShown}
          onSettle={setSettled}
        >
          {sized && outcome !== 'failed' && (
            <Picture
              {...(outcome === 'kept' && loadedSrc !== null ? { src: loadedSrc } : sized)}
              alt={alt}
              draggable={false}
              decoding="async"
              onLoad={handleLoad}
              onError={handleError}
            />
          )}
        </Stage>
        {outcome === 'failed' ? (
          <Unavailable role="alert">The image couldn’t be loaded.</Unavailable>
        ) : (
          <ZoomTools stage={stage} shown={shown} settled={settled} max={ZOOM_RANGE.max} />
        )}
      </Frame>
    </Dialog>
  )
}

const Frame = styled.div`
  position: relative;
  overflow: hidden;
  border-radius: ${radius.card};
  background: ${color.photoStage};
`

const Stage = styled(PanZoomStage)`
  height: ${STAGE_HEIGHT};
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: calc(-1 * ${ring.width});
  }
`

const Picture = styled(LoadingImage)`
  display: block;
  width: 100%;
  height: 100%;
  user-select: none;
`

const Unavailable = styled.p`
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  padding: ${space[6]};
  color: ${color.photoFg};
`
