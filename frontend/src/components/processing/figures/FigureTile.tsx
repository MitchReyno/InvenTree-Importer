import { useId } from 'react'
import styled from 'styled-components'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { ExpandIcon, PhotoBackdrop, media, ratioStyle } from '#/components/ui'
import type { ImageAttributes } from '#/media/images'
import { figureAspect, figureSourceLine, pageBadge } from '#/processing/question-figures'
import { color, icon, radius, ring, space, type, typeVar, zIndex } from '#/theme/generated/tokens'
import { FigurePicture } from './FigurePicture'

/** The question picture's height cap, from the photo-framing design. */
export const FIGURE_MAX_HEIGHT = 320
/** Lower on a phone, so the answer shows with its picture. */
export const FIGURE_NARROW_MAX_HEIGHT = 200

type Props = {
  figure: ProcessingQuestionFigureDto
  /** Counting from 0, in the agent's order. */
  index: number
  count: number
  image: ImageAttributes
  /** "A" and "B" for a pair, "1 / 4" for the large picture of a strip. */
  badge?: string
  onOpen: () => void
}

/** One question picture with its caption and source; the picture opens the larger view. */
export function FigureTile({ figure, index, count, image, badge, onOpen }: Props) {
  const page = pageBadge(figure)
  const statusId = useId()
  const { width, height } = figureAspect(figure)
  const ratio = ratioStyle('--figure-ratio', width / height)

  return (
    <Figure>
      <Open
        type="button"
        aria-label={`Open picture ${index + 1} of ${count}: ${figure.caption}`}
        aria-describedby={statusId}
        onClick={onOpen}
      >
        <Cap data-figure-fit style={ratio}>
          <FigurePicture figure={figure} image={image} showMarks statusId={statusId} />
        </Cap>
        {figure.state === 'ready' && (
          // TODO(#617): after FigurePicture retries a failed load, this copy keeps the failed URL.
          <PhotoBackdrop
            {...image}
            alt=""
            aria-hidden="true"
            data-photo-backdrop
            decoding="async"
          />
        )}
        {badge && <Corner aria-hidden="true">{badge}</Corner>}
        {page && <Page aria-hidden="true">{page}</Page>}
        <Larger aria-hidden="true">
          <ExpandIcon />
        </Larger>
      </Open>
      <figcaption>
        <span>{figure.caption}</span>
        <Source>{figureSourceLine(figure)}</Source>
      </figcaption>
    </Figure>
  )
}

const Figure = styled.figure`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  min-width: 0;
  margin: 0;
  figcaption {
    display: flex;
    flex-direction: column;
    gap: ${space[1]};
    font-size: ${typeVar.small.size};
    overflow-wrap: anywhere;
  }
`

const Open = styled.button`
  position: relative;
  /* The picture, its copy and badges stack here, below fixed page chrome. */
  isolation: isolate;
  display: block;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.photoStage};
  cursor: zoom-in;
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: ${ring.offset};
  }
`

/** A tall picture is held to the card's height cap, centred; marks stay on its frame. */
const Cap = styled.span`
  position: relative;
  /* Over the blurred copy that follows it. */
  z-index: ${zIndex.raised};
  display: block;
  width: min(100%, calc(${FIGURE_MAX_HEIGHT}px * var(--figure-ratio)));
  margin-inline: auto;
  ${media.narrow} {
    width: min(100%, calc(${FIGURE_NARROW_MAX_HEIGHT}px * var(--figure-ratio)));
  }
`

const Chip = styled.span`
  position: absolute;
  /* Over the picture and its blurred copy. */
  z-index: calc(${zIndex.raised} + 1);
  top: ${space[3]};
  padding: ${space[1]} ${space[3]};
  border-radius: ${radius.pill};
  ${type.pill}
  line-height: 1;
`

const Corner = styled(Chip)`
  left: ${space[3]};
  background: ${color.photoScrim};
  color: ${color.photoFg};
`

const Page = styled(Chip)`
  right: ${space[3]};
  background: ${color.surface};
  color: ${color.fg};
`

const Larger = styled.span`
  position: absolute;
  /* Over the picture and its blurred copy. */
  z-index: calc(${zIndex.raised} + 1);
  right: ${space[3]};
  bottom: ${space[3]};
  display: inline-grid;
  place-items: center;
  width: ${icon.lg};
  height: ${icon.lg};
  border-radius: ${radius.sm};
  background: ${color.photoScrim};
  color: ${color.photoFg};
  svg {
    width: ${icon.sm};
    height: ${icon.sm};
  }
`

const Source = styled.span`
  color: ${color.muted};
`
