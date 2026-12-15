import styled from 'styled-components'

import type { ImageAttributes } from '#/media/images'
import { chipFrame } from '#/media/photo-frame'
import { color, radius } from '#/theme/generated/tokens'

import { PhotoStage } from './PhotoStage'

/** Chip heights beside readings: Examine's denser list, and Review's observation lists. */
export const REGION_CHIP_HEIGHT = { examine: 56, review: 64 } as const

type RegionChipProps = {
  image: ImageAttributes
  alt: string
  /** The chip's height in CSS pixels; its width follows the region. */
  height: number
  className?: string
}

/** A region shown beside its reading: fixed height, width from the region's shape. */
export function RegionChip({ image, alt, height, className }: RegionChipProps) {
  const frame = chipFrame(image, height)
  return (
    <Chip
      className={className}
      data-region-chip
      style={{ width: frame.width, height: frame.height }}
    >
      <PhotoStage
        // The chip is drawn at its own width, whatever the caller's crop was sized for.
        image={{ ...image, sizes: `${frame.width}px` }}
        alt={alt}
        fit={frame.fit}
        // A failed region keeps its name for assistive technology.
        fallback={
          <span role="img" aria-label={alt}>
            ▧
          </span>
        }
      />
    </Chip>
  )
}

const Chip = styled.span`
  display: block;
  flex: none;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.thumb};
`
