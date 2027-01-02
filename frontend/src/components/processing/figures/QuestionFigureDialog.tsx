import { useId, useRef, useState, type KeyboardEvent } from 'react'
import styled from 'styled-components'
import {
  Button,
  ChevronLeftIcon,
  ChevronRightIcon,
  Link,
  media,
  MinusIcon,
  ModalFrame,
  ModalTitle,
  PanZoomStage,
  PlusIcon,
  Switch,
  VisuallyHidden,
  type PanZoomHandle,
} from '#/components/ui'
import type { QuestionFigureSize } from '#/media/types'
import type { Size } from '#/media/photo-frame'
import { useKeyedState } from '#/media/useKeyedState'
import { pixelBox } from '#/media/zoom'
import { batchHref } from '#/navigation/batch-route'
import { figureAspect, figureShownLine, markText, pageBadge } from '#/processing/question-figures'
import {
  color,
  icon,
  opacity,
  radius,
  ring,
  size,
  space,
  type,
  typeVar,
} from '#/theme/generated/tokens'
import { FigurePicture } from './FigurePicture'
import { FigureThumbnails } from './FigureThumbnails'
import { FigureWholePage } from './FigureWholePage'
import type { QuestionFiguresProps } from './QuestionFigures'

type Props = QuestionFiguresProps & {
  /** The picture the dialog opens on, counting from 0. */
  initial: number
  src: (index: number, size: QuestionFigureSize) => string
  onClose: () => void
}

/** Zoom as a scale of the picture fitted to the stage; the buttons step between these levels. */
const ZOOM_LEVELS = [1, 1.5, 2, 3, 4]
const FIT = ZOOM_LEVELS[0]
const ZOOM_RANGE = { min: FIT, max: ZOOM_LEVELS[ZOOM_LEVELS.length - 1] }
/** The stage's height; a fitted picture is as large as fits in it. */
const STAGE_HEIGHT = 'min(60vh, 560px)'

/** The zoom of one picture; another picture starts again at Fit. */
interface ZoomState {
  shown: number
  settled: number
}

const AT_FIT: ZoomState = { shown: FIT, settled: FIT }

/** The largest box of the picture's shape that fits the stage. */
function fitted(stage: Size, ratio: number): Size | null {
  if (stage.width <= 0 || stage.height <= 0) {
    return null
  }
  const width = Math.min(stage.width, stage.height * ratio)
  return { width, height: width / ratio }
}

/**
 * A larger view of a question's pictures: zoom, Fit and the whole page, previous and next with
 * the thumbnails and the arrow keys, the agent's marks on or off, why it shows the picture, its
 * marks in words, where it came from, and the way to Capture.
 */
export function QuestionFigureDialog({
  figures,
  batchId,
  questionTitle,
  lot,
  captureHref,
  initial,
  src,
  onClose,
}: Props) {
  const titleId = useId()
  const [index, setIndex] = useState(initial)
  // Kept while moving between pictures, so hidden marks stay hidden.
  const [showMarks, setShowMarks] = useState(true)
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 })
  const [whole, setWhole] = useState(false)
  const stage = useRef<PanZoomHandle>(null)
  const count = figures.length
  const shown = Math.min(index, count - 1)
  const figure = figures[shown]
  const removed = figure.state === 'removed'
  const photoHref = batchHref(batchId, {
    tab: 'capture',
    photoId: figure.source.evidence_id,
    versionId: figure.source.version_id,
  })
  const photoLabel = figure.evidence_label ?? 'The photo'
  const aspect = whole
    ? { width: figure.page_width, height: figure.page_height }
    : figureAspect(figure)
  const marks = figure.marks ?? []
  const page = pageBadge(figure)
  const content = fitted(stageSize, aspect.width / aspect.height)
  // Each picture's stage starts at Fit, so its zoom does too, even on a picture shown before; so
  // does a stage that lost its box and got it back.
  const [zoom, setZoom] = useKeyedState(`${shown}:${pixelBox(content) !== null}`, AT_FIT)
  const percent = Math.round(zoom.shown * 100)
  const announced = Math.round(zoom.settled * 100)
  const zoomed = zoom.shown > FIT

  function showZoom(next: number) {
    setZoom((current) => ({ ...current, shown: next }))
  }

  function settleZoom(next: number) {
    setZoom((current) => ({ ...current, settled: next }))
  }

  function show(next: number) {
    if (next < 0 || next >= count) {
      return
    }
    setIndex(next)
    setWhole(false)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // The thumbnail strip handles its own arrows, and the stage those it pans by.
    if (event.defaultPrevented) {
      return
    }
    const arrow = event.key.startsWith('Arrow')
    // A zoomed picture's arrows belong to it, even at an edge it can't pan past.
    const onStage =
      event.target instanceof HTMLElement && event.target.hasAttribute('data-pan-zoom-stage')
    if (arrow && zoomed && onStage) {
      event.preventDefault()
      return
    }
    if (event.key === 'ArrowLeft') {
      show(shown - 1)
    } else if (event.key === 'ArrowRight') {
      show(shown + 1)
    } else {
      return
    }
    event.preventDefault()
  }

  return (
    <ModalFrame wide onClose={onClose} labelledBy={titleId}>
      {/* Focusable by click, so the arrow keys still move after a click on the picture. */}
      <Body tabIndex={-1} onKeyDown={handleKeyDown}>
        <Header>
          <Titles>
            <ModalTitle asChild>
              <Title id={titleId} tabIndex={-1}>
                {figure.caption}
              </Title>
            </ModalTitle>
            <Muted>
              Picture {shown + 1} of {count} · {questionTitle}
            </Muted>
          </Titles>
          <Switch label="Show the agent’s marks" checked={showMarks} onChange={setShowMarks} />
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </Header>
        <Columns>
          <Main>
            <StageFrame>
              <Stage
                ref={stage}
                data-testid="figure-stage"
                tabIndex={zoomed ? 0 : -1}
                role="region"
                label={
                  zoomed
                    ? `Picture at ${percent}%; drag or use the arrow keys to move around it`
                    : 'Picture'
                }
                range={ZOOM_RANGE}
                levels={ZOOM_LEVELS}
                content={content}
                contentKey={String(shown)}
                onResize={setStageSize}
                onZoom={showZoom}
                onSettle={settleZoom}
              >
                <Canvas>
                  {whole ? (
                    <FigureWholePage figure={figure} batchId={batchId} />
                  ) : (
                    <FigurePicture figure={figure} src={src(shown, 'view')} showMarks={showMarks} />
                  )}
                </Canvas>
              </Stage>
              {page && <PageBadge>{page}</PageBadge>}
              {count > 1 && (
                <>
                  <Nav
                    type="button"
                    $side="left"
                    aria-label="Previous picture"
                    aria-disabled={shown === 0}
                    onClick={() => show(shown - 1)}
                  >
                    <ChevronLeftIcon />
                  </Nav>
                  <Nav
                    type="button"
                    $side="right"
                    aria-label="Next picture"
                    aria-disabled={shown === count - 1}
                    onClick={() => show(shown + 1)}
                  >
                    <ChevronRightIcon />
                  </Nav>
                </>
              )}
              <Tools role="group" aria-label="Zoom">
                <Tool
                  type="button"
                  aria-label="Zoom out"
                  aria-disabled={!zoomed}
                  onClick={() => stage.current?.step(-1)}
                >
                  <MinusIcon />
                </Tool>
                <Level>{percent}%</Level>
                <VisuallyHidden aria-live="polite">Zoom {announced}%</VisuallyHidden>
                <Tool
                  type="button"
                  aria-label="Zoom in"
                  aria-disabled={zoom.shown >= ZOOM_RANGE.max}
                  onClick={() => stage.current?.step(1)}
                >
                  <PlusIcon />
                </Tool>
                <Tool
                  type="button"
                  $text
                  aria-label="Fit to the window"
                  onClick={() => stage.current?.fit()}
                >
                  Fit
                </Tool>
                <Tool
                  type="button"
                  $text
                  aria-label="Show the whole original photo"
                  aria-pressed={whole}
                  onClick={() => setWhole(!whole)}
                >
                  Whole photo
                </Tool>
              </Tools>
            </StageFrame>
            {count > 1 && (
              <FigureThumbnails
                figures={figures}
                current={shown}
                onSelect={show}
                label="Pictures for this question"
                thumbSrc={(thumb) => src(thumb, 'thumb')}
                showMarks={showMarks}
                large
              />
            )}
          </Main>
          <Aside aria-label="About this picture">
            <Section>
              <Label>Why the agent shows this</Label>
              <p>{figure.why}</p>
            </Section>
            <Section>
              <Label>Marks</Label>
              {marks.length > 0 ? (
                <Marks aria-label="Marks">
                  {marks.map((mark, markIndex) => (
                    <li key={markIndex}>
                      <Swatch aria-hidden="true" />
                      {markText(mark)}
                    </li>
                  ))}
                </Marks>
              ) : (
                <Muted>No marks on this picture.</Muted>
              )}
            </Section>
            <Facts>
              <dt>From</dt>
              <dd>
                {removed ? `${photoLabel} (removed)` : <Link href={photoHref}>{photoLabel}</Link>}
                {lot && ` · ${lot}`}
              </dd>
              <dt>Shown</dt>
              <dd>{figureShownLine(figure)}</dd>
            </Facts>
            <Muted>
              The original isn’t changed. Open it in Capture to see the whole photo or add a better
              one.
            </Muted>
            <Actions>
              {!removed && (
                <Button as="a" size="sm" href={photoHref}>
                  Open in Capture
                </Button>
              )}
              <Button as="a" size="sm" variant="ghost" href={captureHref}>
                Add a photo
              </Button>
            </Actions>
          </Aside>
        </Columns>
      </Body>
    </ModalFrame>
  )
}

const Body = styled.div`
  outline: none;
  display: flex;
  flex-direction: column;
  gap: ${space[6]};
`

const Header = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[5]};
`

const Titles = styled.div`
  display: flex;
  flex: 1 1 16rem;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
`

const Title = styled.h2`
  margin: 0;
  ${type.h2}
`

const Muted = styled.span`
  color: ${color.muted};
  font-size: ${typeVar.small.size};
`

const Columns = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 300px);
  gap: ${space[8]};
  ${media.stacked} {
    grid-template-columns: minmax(0, 1fr);
  }
`

const Main = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[4]};
  min-width: 0;
`

const StageFrame = styled.div`
  position: relative;
  border-radius: ${radius.card};
  overflow: hidden;
  background: ${color.photoStage};
`

const Stage = styled(PanZoomStage)`
  height: ${STAGE_HEIGHT};
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: calc(-1 * ${ring.width});
  }
`

const Canvas = styled.div`
  width: 100%;
  height: 100%;
  user-select: none;
`

const PageBadge = styled.span`
  position: absolute;
  top: ${space[4]};
  right: ${space[4]};
  padding: ${space[1]} ${space[3]};
  border-radius: ${radius.pill};
  background: ${color.surface};
  color: ${color.fg};
  ${type.pill}
  line-height: 1;
`

// Limits use aria-disabled rather than disabled, so a control pressed to its limit keeps focus.
const Nav = styled.button<{ $side: 'left' | 'right' }>`
  position: absolute;
  top: 50%;
  ${({ $side }) => $side}: ${space[4]};
  display: grid;
  place-items: center;
  width: ${size.touch};
  height: ${size.touch};
  transform: translateY(-50%);
  border: 0;
  border-radius: ${radius.round};
  background: ${color.surface};
  color: ${color.fg};
  cursor: pointer;
  svg {
    width: ${icon.md};
    height: ${icon.md};
  }
  &[aria-disabled='true'] {
    opacity: ${opacity.disabled};
    cursor: not-allowed;
  }
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: ${ring.offset};
  }
`

const Tools = styled.div`
  position: absolute;
  left: ${space[4]};
  bottom: ${space[4]};
  display: flex;
  align-items: center;
  gap: ${space[2]};
  padding: ${space[2]};
  border-radius: ${radius.input};
  background: ${color.photoScrim};
  color: ${color.photoFg};
`

const Tool = styled.button<{ $text?: boolean }>`
  display: grid;
  place-items: center;
  min-width: ${size.control};
  height: ${size.control};
  padding: 0 ${({ $text }) => ($text ? space[3] : '0')};
  border: 0;
  border-radius: ${radius.sm};
  background: transparent;
  color: inherit;
  ${type.pill}
  cursor: pointer;
  svg {
    width: ${icon.md};
    height: ${icon.md};
  }
  &[aria-pressed='true'] {
    background: ${color.accent};
    color: ${color.onAccent};
  }
  &[aria-disabled='true'] {
    opacity: ${opacity.disabled};
    cursor: not-allowed;
  }
  &:focus-visible {
    outline: ${ring.width} solid ${color.photoFg};
  }
`

const Level = styled.span`
  min-width: 3.5em;
  text-align: center;
  ${type.monoStrong}
`

const Aside = styled.aside`
  display: flex;
  flex-direction: column;
  gap: ${space[6]};
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: ${typeVar.body.size};
  p {
    margin: 0;
  }
`

const Section = styled.section`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
`

const Label = styled.h3`
  margin: 0;
  ${type.label}
  color: ${color.muted};
`

const Marks = styled.ul`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    align-items: center;
    gap: ${space[3]};
  }
`

const Swatch = styled.span`
  flex: none;
  width: ${space[5]};
  height: ${space[5]};
  border: 3px solid ${color.highlight};
  border-radius: ${radius.xs};
  box-sizing: border-box;
`

const Facts = styled.dl`
  display: grid;
  grid-template-columns: minmax(0, 5rem) minmax(0, 1fr);
  gap: ${space[2]} ${space[5]};
  margin: 0;
  dt {
    color: ${color.muted};
    font-size: ${typeVar.small.size};
  }
  dd {
    margin: 0;
    min-width: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
