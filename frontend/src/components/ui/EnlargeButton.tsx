import { useState, type ReactNode } from 'react'
import styled from 'styled-components'
import type { ImageAttributes } from '#/media/images'
import { ImagePreviewDialog } from './ImagePreviewDialog'
import { photoFocusRing } from './photo-focus'

type EnlargeButtonProps = {
  /** The image for the larger view, offering every size worth zooming into. */
  image: ImageAttributes
  /** What the image shows, which names the button and titles the larger view. */
  alt: string
  /** The small image; it fills the button, which fills its parent's box. */
  children: ReactNode
}

/** A small image that opens larger. Not for one inside another control, which keeps its action. */
export function EnlargeButton({ image, alt, children }: EnlargeButtonProps) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Open
        type="button"
        aria-haspopup="dialog"
        aria-label={`Enlarge: ${alt}`}
        onClick={() => setOpen(true)}
      >
        {children}
      </Open>
      {open && <ImagePreviewDialog image={image} alt={alt} onClose={() => setOpen(false)} />}
    </>
  )
}

const Open = styled.button`
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: inherit;
  background: none;
  color: inherit;
  cursor: zoom-in;
  &:focus-visible {
    outline: none;
  }
  &:focus-visible::after {
    ${photoFocusRing}
  }
`
