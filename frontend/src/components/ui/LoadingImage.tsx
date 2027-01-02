import { useState, type ComponentProps, type SyntheticEvent } from 'react'
import styled from 'styled-components'
import { pictureKey } from '#/media/images'
import { useKeyedState } from '#/media/useKeyedState'
import { skeletonFill } from './Loading'

type LoadingImageProps = Omit<ComponentProps<'img'>, 'src' | 'alt' | 'ref'> & {
  src: string
  /** Empty for a decorative image. */
  alt: string
}

/**
 * Every image in the app: it shows the loading skeleton in its own box until its file loads or
 * fails. Another picture starts again from the skeleton, and a sharper size of the same picture
 * keeps the one shown. Its surface sets the box, so nothing moves when the file arrives.
 */
export function LoadingImage({ src, alt, onLoad, onError, ...rest }: LoadingImageProps) {
  const picture = pictureKey(src)
  const [loaded, setLoaded] = useKeyedState(picture, false)
  // Kept by URL, so a retry or another size shows the skeleton again.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const loading = !loaded && failedSrc !== src

  function handleLoad(event: SyntheticEvent<HTMLImageElement>) {
    setLoaded(() => true)
    onLoad?.(event)
  }

  function handleError(event: SyntheticEvent<HTMLImageElement>) {
    setFailedSrc(src)
    onError?.(event)
  }

  return (
    <Image
      {...rest}
      // A new element per picture, or the browser would keep showing the last one over the skeleton.
      key={picture}
      src={src}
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
