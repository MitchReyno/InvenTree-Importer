import styled from 'styled-components'
import type { ProcessingImageCropDto } from '@invimport/contracts'
import { belowCondition, EnlargeButton, LoadingImage, ratioStyle } from '#/components/ui'
import { renderedView } from '#/media/images'
import type { QuestionFigureSize } from '#/media/types'
import { cropAspect, cropStateText } from '#/processing/images-review'
import { breakpoint, color, space, typeVar } from '#/theme/generated/tokens'
import { useRetriedImage } from './useRetriedImage'

type Props = {
  crop: ProcessingImageCropDto
  /** Where the crop route serves each size; asked only once the crop is ready. */
  src: (size: QuestionFigureSize) => string
  alt: string
  /** The picture has loaded, so the operator has seen what it would attach. */
  onLoaded?: () => void
}

/** About how wide a card's square stage gets in the proposal's grid. */
const STAGE_WIDTH = 360

/** A proposed crop as the app rendered it, in a square stage; one not ready says why instead. */
export function CropPicture({ crop, src, alt, onLoaded }: Props) {
  const aspect = cropAspect(crop.recipe)
  const share = Math.min(1, aspect.width / aspect.height)
  // One card fills the row on a narrow screen.
  const sizes = `${belowCondition(breakpoint.narrow)} ${Math.ceil(100 * share)}vw, ${Math.ceil(STAGE_WIDTH * share)}px`
  const image = renderedView(crop.sizes, aspect, src, sizes)
  const { shown, failed, handleError, handleLoad } = useRetriedImage(image, onLoaded)
  const unavailable =
    cropStateText(crop.state) ?? (failed ? 'Picture couldn’t be loaded' : undefined)

  return (
    <Stage data-crop-state={crop.state}>
      {crop.state === 'ready' && (
        <Fit style={ratioStyle('--crop-ratio', aspect.width / aspect.height)} hidden={failed}>
          <EnlargeButton image={image} alt={alt}>
            <LoadingImage
              {...shown}
              alt={alt}
              draggable={false}
              onError={handleError}
              onLoad={handleLoad}
            />
          </EnlargeButton>
        </Fit>
      )}
      {unavailable && <Placeholder>{unavailable}</Placeholder>}
    </Stage>
  )
}

const Stage = styled.div`
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  background: ${color.photoStage};
`

/** The whole crop at its own shape; the stage is square, so its ratio alone fits it. */
const Fit = styled.div`
  width: min(100%, calc(100% * var(--crop-ratio)));
  aspect-ratio: var(--crop-ratio);
  img {
    display: block;
    width: 100%;
    height: 100%;
  }
  &[hidden] {
    display: none;
  }
`

const Placeholder = styled.span`
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: ${space[3]};
  color: ${color.photoFg};
  font-size: ${typeVar.small.size};
  text-align: center;
`
