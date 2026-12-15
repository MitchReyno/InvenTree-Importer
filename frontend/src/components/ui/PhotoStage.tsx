import { useState, type CSSProperties, type ReactNode } from 'react'
import styled from 'styled-components'

import type { ImageAttributes } from '#/media/images'
import type { FrameFit } from '#/media/photo-frame'
import { color } from '#/theme/generated/tokens'

import { ratioStyle } from './ratio-style'

/** An image whose size is not known until it loads, such as a crop served by URL alone. */
type UnsizedImage = { src: string; width?: undefined; height?: undefined }

type PhotoStageProps = {
  /** Without dimensions, the image is fitted whole across the stage and takes no overlays. */
  image: ImageAttributes | UnsizedImage
  alt: string
  /** `cover` fills the stage; `contain` shows the whole image over its own blurred copy. */
  fit: FrameFit
  loading?: 'lazy' | 'eager'
  /** Shown on the stage in place of the image when it fails to load. */
  fallback?: ReactNode
  /**
   * With `contain` only: laid over the image's own rectangle, so positioned marks keep the
   * image's coordinates. A `cover` image is cropped, so it takes no overlays.
   */
  children?: ReactNode
  className?: string
}

/** The CSS variable the fitted rectangle reads; one inline value avoids a class per ratio. */
function ratioVariable(image: ImageAttributes | UnsizedImage): CSSProperties | undefined {
  return image.width === undefined
    ? undefined
    : ratioStyle('--photo-ratio', image.width / image.height)
}

/**
 * A photo framed by its surface: it fills the box its parent sets, never sizing it. A whole
 * image leaves spare area, which shows a blurred, dimmed copy of itself rather than flat bars.
 */
export function PhotoStage({
  image,
  alt,
  fit,
  loading = 'lazy',
  fallback,
  children,
  className,
}: PhotoStageProps) {
  // Keyed by URL, so a replacement image gets its own attempt.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const failed = failedSrc === image.src
  const sized = image.width !== undefined
  // An unsized image fills the stage's box and is contained by `object-fit`, so its position is
  // known only to the browser and no overlay can follow it.
  const frame = sized ? fit : 'cover'
  return (
    <Stage
      className={className}
      data-photo-stage={fit}
      data-photo-size={sized ? undefined : 'unknown'}
    >
      {failed ? (
        fallback
      ) : (
        <>
          {fit === 'contain' && (
            <PhotoBackdrop
              {...image}
              alt=""
              aria-hidden="true"
              data-photo-backdrop
              loading={loading}
              decoding="async"
            />
          )}
          <Fitted $frame={frame} $fit={fit} style={ratioVariable(image)}>
            <img
              {...image}
              alt={alt}
              loading={loading}
              decoding="async"
              onError={() => setFailedSrc(image.src)}
            />
            {sized && fit === 'contain' && children}
          </Fitted>
        </>
      )}
    </Stage>
  )
}

const Stage = styled.span`
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
  container-type: size;
  background: ${color.photoStage};
  color: ${color.photoFg};
`
/** The blurred, dimmed copy behind a whole image; its parent must clip it. */
export const PhotoBackdrop = styled.img`
  position: absolute;
  /* literal-allowed: overscan twice the blur radius keeps the blur's soft edge outside the stage */
  inset: -32px;
  width: calc(100% + 64px);
  height: calc(100% + 64px);
  object-fit: cover;
  /* literal-allowed: the mat's blur and dimming from the photo-framing design */
  filter: blur(16px) brightness(0.55) saturate(1.1);
  pointer-events: none;
`
const Fitted = styled.span<{ $frame: FrameFit; $fit: FrameFit }>`
  position: relative;
  display: block;
  ${({ $frame }) =>
    $frame === 'cover'
      ? 'width: 100%; height: 100%;'
      : 'aspect-ratio: var(--photo-ratio); width: min(100cqw, calc(100cqh * var(--photo-ratio)));'}
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: ${({ $fit }) => $fit};
  }
`
