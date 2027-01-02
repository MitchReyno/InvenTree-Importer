import { useState } from 'react'
import styled from 'styled-components'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import type { QuestionFigureSize } from '#/media/types'
import { figureAspect, figureImage } from '#/processing/question-figures'
import { belowCondition } from '#/components/ui'
import { breakpoint, space } from '#/theme/generated/tokens'
import { FigureThumbnails } from './FigureThumbnails'
import { FIGURE_MAX_HEIGHT, FIGURE_NARROW_MAX_HEIGHT, FigureTile } from './FigureTile'
import { QuestionFigureDialog } from './QuestionFigureDialog'

export type QuestionFiguresProps = {
  figures: readonly ProcessingQuestionFigureDto[]
  batchId: string
  /** Where a picture is served, counting from 0 in the agent's order. */
  src: (index: number, size: QuestionFigureSize) => string
  /** The question's title, which the larger view names beside each picture. */
  questionTitle: string
  /** The lot the question is about, when it is one. */
  lot?: string
  /** Where "Add a photo" goes. */
  captureHref: string
}

/** A tile is as wide as its card allows, up to its height cap. */
function tileSizes(figure: ProcessingQuestionFigureDto) {
  const { width, height } = figureAspect(figure)

  const within = (maxHeight: number) => `min(100vw, ${Math.ceil((maxHeight * width) / height)}px)`

  return `${belowCondition(breakpoint.narrow)} ${within(FIGURE_NARROW_MAX_HEIGHT)}, ${within(FIGURE_MAX_HEIGHT)}`
}

const PAIR_BADGES = ['A', 'B']

/** One picture fills the card, two compare side by side, more show one with a strip. */
function galleryLayout(count: number) {
  if (count === 1) {
    return 'single'
  }
  return count === 2 ? 'pair' : 'strip'
}

/**
 * The agent's pictures for a question, in its order: one at full width, two side by side, or
 * three to five as one large picture with a thumbnail strip. Each opens the larger view.
 */
export function QuestionFigures(props: QuestionFiguresProps) {
  const { figures, src } = props
  const [shown, setShown] = useState(0)
  // The picture the larger view opened on, or null while it is closed.
  const [opened, setOpened] = useState<number | null>(null)
  const count = figures.length
  const layout = galleryLayout(count)
  const current = Math.min(shown, count - 1)

  function tile(index: number, badge?: string) {
    return (
      <FigureTile
        key={index}
        figure={figures[index]}
        index={index}
        count={count}
        image={figureImage(figures[index], (size) => src(index, size), tileSizes(figures[index]))}
        badge={badge}
        onOpen={() => setOpened(index)}
      />
    )
  }

  return (
    <>
      <Gallery
        role="group"
        aria-label={
          count === 1 ? 'Picture for this question' : `${count} pictures for this question`
        }
        data-layout={layout}
      >
        {layout === 'single' && tile(0)}
        {layout === 'pair' && figures.map((_, index) => tile(index, PAIR_BADGES[index]))}
        {layout === 'strip' && (
          <>
            {tile(current, `${current + 1} / ${count}`)}
            <FigureThumbnails
              figures={figures}
              current={current}
              onSelect={setShown}
              label="Pictures"
              src={src}
            />
          </>
        )}
      </Gallery>
      {opened !== null && (
        <QuestionFigureDialog {...props} initial={opened} onClose={() => setOpened(null)} />
      )}
    </>
  )
}

const Gallery = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  &[data-layout='pair'] {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
`
