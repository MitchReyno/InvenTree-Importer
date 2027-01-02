import { useId, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import styled from 'styled-components'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { media, ratioStyle } from '#/components/ui'
import { clampRatio } from '#/media/photo-frame'
import type { QuestionFigureSize } from '#/media/types'
import { figureAspect, figureImage } from '#/processing/question-figures'
import { color, radius, ring, space } from '#/theme/generated/tokens'
import { FigurePicture } from './FigurePicture'

const ARROW_STEP: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 }

/** A thumbnail's width is its height times the figure's ratio, within the strip's clamp. */
function thumbStyle(figure: ProcessingQuestionFigureDto): CSSProperties {
  const { width, height } = figureAspect(figure)
  return ratioStyle('--thumb-ratio', clampRatio(width / height))
}

function figureRatio(figure: ProcessingQuestionFigureDto): CSSProperties {
  const { width, height } = figureAspect(figure)
  return ratioStyle('--figure-ratio', width / height)
}

/** The thumbnails' heights from the photo-framing design. */
const THUMB_HEIGHT = { strip: 56, large: 72 }

function thumbSizes(figure: ProcessingQuestionFigureDto, large: boolean) {
  const { width, height } = figureAspect(figure)
  const box = THUMB_HEIGHT[large ? 'large' : 'strip']
  return `${Math.ceil((box * width) / height)}px`
}

type Props = {
  figures: readonly ProcessingQuestionFigureDto[]
  /** The picture shown, counting from 0. */
  current: number
  onSelect: (index: number) => void
  label: string
  /** Where a picture is served, counting from 0. */
  src: (index: number, size: QuestionFigureSize) => string
  large?: boolean
  /** Whether the agent's marks are drawn, so the dialog's switch covers its strip too. */
  showMarks?: boolean
}

/**
 * The question's pictures as a strip of thumbnails, the shown one marked current. One tab stop;
 * Left and Right show the previous or next picture and move focus with it.
 */
export function FigureThumbnails({
  figures,
  current,
  onSelect,
  label,
  src,
  large = false,
  showMarks = true,
}: Props) {
  const statusId = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = ARROW_STEP[event.key]
    if (step === undefined) {
      return
    }
    // Handled here, so an enclosing dialog doesn't move a second time.
    event.preventDefault()
    const next = index + step
    if (next < 0 || next >= figures.length) {
      return
    }
    onSelect(next)
    buttons.current[next]?.focus()
  }

  return (
    <Strip role="group" aria-label={label}>
      {figures.map((figure, index) => (
        <Thumb
          key={index}
          ref={(element) => {
            buttons.current[index] = element
          }}
          type="button"
          $large={large}
          style={thumbStyle(figure)}
          aria-label={`Picture ${index + 1}: ${figure.caption}`}
          aria-current={index === current ? 'true' : undefined}
          tabIndex={index === current ? 0 : -1}
          onClick={() => onSelect(index)}
          aria-describedby={`${statusId}-${index}`}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          <Fit data-figure-fit style={figureRatio(figure)}>
            <FigurePicture
              figure={figure}
              image={figureImage(figure, (size) => src(index, size), thumbSizes(figure, large))}
              showMarks={showMarks}
              statusId={`${statusId}-${index}`}
              compact
            />
          </Fit>
        </Thumb>
      ))}
    </Strip>
  )
}

const Strip = styled.div`
  display: flex;
  gap: ${space[3]};
  overflow-x: auto;
  padding: ${space[1]};
`

const Thumb = styled.button<{ $large: boolean }>`
  --thumb-height: ${({ $large }) => THUMB_HEIGHT[$large ? 'large' : 'strip']}px;
  flex: none;
  display: grid;
  place-items: center;
  height: var(--thumb-height);
  width: calc(var(--thumb-height) * var(--thumb-ratio));
  container-type: size;
  padding: 0;
  overflow: hidden;
  background: ${color.photoStage};
  border: 2px solid transparent;
  border-radius: ${radius.input};
  cursor: pointer;
  &[aria-current='true'] {
    border-color: ${color.accent};
  }
  ${media.compact} {
    /* literal-allowed: tall enough that a 0.6 thumbnail keeps a 44 px touch width */
    --thumb-height: 74px;
  }
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: ${ring.offset};
  }
`

/** The whole figure at its own shape, centred in the thumbnail. */
const Fit = styled.span`
  display: block;
  width: min(100cqw, calc(100cqh * var(--figure-ratio)));
`
