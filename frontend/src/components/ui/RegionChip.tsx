import styled from 'styled-components'
import { color, radius } from '#/theme/generated/tokens'
import type { ImageAttributes } from '#/media/images'
import { chipFrame } from '#/media/photo-frame'
import { PhotoStage } from './PhotoStage'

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
        image={image}
        alt={alt}
        fit={frame.fit}
        fallback={<span aria-hidden="true">▧</span>}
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
