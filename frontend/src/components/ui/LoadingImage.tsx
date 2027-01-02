import type { ComponentProps, SyntheticEvent } from 'react'
import styled from 'styled-components'
import { pictureKey } from '#/media/images'
import { useKeyedState } from '#/media/useKeyedState'
import { skeletonFill } from './Loading'

type LoadingImageProps = Omit<ComponentProps<'img'>, 'src' | 'alt' | 'ref'> & {
  src: string
  /** Empty for a decorative image. */
  alt: string
}

/** What has loaded of one picture. */
type Loaded = {
  /** The file the browser last showed. */
  src: string | null
  /** Another size failed after it, so the picture stays on it. */
  kept: boolean
}

const NOTHING: Loaded = { src: null, kept: false }

/**
 * Every image in the app: it shows the loading skeleton in its own box until its file loads or
 * fails. Another picture starts again from the skeleton. Another size of the same picture keeps
 * the one shown while it loads, and for good if it fails, which `onError` then isn't told of.
 * Its surface sets the box, so nothing moves when the file arrives.
 */
export function LoadingImage({
  src,
  srcSet,
  sizes,
  alt,
  onLoad,
  onError,
  ...rest
}: LoadingImageProps) {
  const picture = pictureKey(src)
  const [loaded, setLoaded] = useKeyedState(picture, NOTHING)
  // Kept by URL, so a retry or another size shows the skeleton again.
  const [failedSrc, setFailedSrc] = useKeyedState<string | null>(picture, null)
  const loading = loaded.src === null && failedSrc !== src
  const source = loaded.kept && loaded.src !== null ? { src: loaded.src } : { src, srcSet, sizes }

  function handleLoad(event: SyntheticEvent<HTMLImageElement>) {
    const shown = event.currentTarget.currentSrc || event.currentTarget.src
    setLoaded(({ kept }) => ({ src: shown, kept }))
    onLoad?.(event)
  }

  function handleError(event: SyntheticEvent<HTMLImageElement>) {
    if (loaded.src !== null && !loaded.kept) {
      setLoaded((current) => ({ ...current, kept: true }))
      return
    }
    setLoaded(() => NOTHING)
    setFailedSrc(() => src)
    onError?.(event)
  }

  return (
    <Image
      {...rest}
      // A new element per picture, or the browser would keep showing the last one over the skeleton.
      key={picture}
      {...source}
      alt={alt}
      data-loading={loading ? '' : undefined}
      onLoad={handleLoad}
      onError={handleError}
    />
  )
}

const Image = styled.img`
  &[data-loading] {
    /* Some browsers write the alternative text over an image that is still loading. */
    color: transparent;
    ${skeletonFill}
  }
`
