import { useState, type CSSProperties, type ReactNode } from 'react'
import styled from 'styled-components'
import { color } from '#/theme/generated/tokens'
import type { ImageAttributes } from '#/media/images'
import type { FrameFit } from '#/media/photo-frame'

type PhotoStageProps = {
  image: ImageAttributes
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
function ratioVariable(image: ImageAttributes): CSSProperties {
  return { ['--photo-ratio' as string]: image.width / image.height }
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
  return (
    <Stage className={className} data-photo-stage={fit}>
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
          <Fitted $fit={fit} style={ratioVariable(image)}>
            <img
              {...image}
              alt={alt}
              loading={loading}
              decoding="async"
              onError={() => setFailedSrc(image.src)}
            />
            {fit === 'contain' && children}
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
const Fitted = styled.span<{ $fit: FrameFit }>`
  position: relative;
  display: block;
  ${({ $fit }) =>
    $fit === 'cover'
      ? 'width: 100%; height: 100%;'
      : 'aspect-ratio: var(--photo-ratio); width: min(100cqw, calc(100cqh * var(--photo-ratio)));'}
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: ${({ $fit }) => $fit};
  }
`
