import type { ReactNode } from 'react'
import styled, { css } from 'styled-components'
import { color, radius, ring, size, space, typeVar } from '#/theme/generated/tokens'
import { media } from './media'
import { Skeleton } from './Loading'
import { linkTouchArea } from './primitives'
import type { ImageAttributes } from '#/media/images'
import { useKeyedState } from '#/media/useKeyedState'
import { LoadingImage } from './LoadingImage'
import { photoFocusRing } from './photo-focus'

/** Capture's justified rows: the target preview height, and how far a row may stretch it. */
export const EVIDENCE_ROW = { height: 160, compactHeight: 150, maxStretch: 1.5 } as const

export type EvidenceKind = 'photo' | 'document'
export type PreviewState = 'ready' | 'preparing' | 'failed'

type EvidenceTileProps = {
  /**
   * Preview image, as a URL or sized attributes; without one the tile shows the file name. It
   * fills a box of the `--tile-ratio` the grid sets (4:3 by default), cropping to fit.
   */
  preview?: string | ImageAttributes
  name: string
  /** What the file supports, such as "1 lot". */
  support?: string
  note?: string
  kind: EvidenceKind
  state: PreviewState
  /** Why a tile has no preview, when it isn't that making one failed. */
  noPreview?: string
  selectable?: boolean
  selected?: boolean
  onOpen: () => void
  onSelect?: (selected: boolean) => void
  onRetry?: () => void
  /** A move handle, drawn on the tile's top-left corner. */
  handle?: ReactNode
  /** Opens the file's note; the tile then shows "＋ Note" or "Edit note". */
  onNote?: () => void
  /** An actions menu, drawn at the end of the caption. */
  actions?: ReactNode
  /** Set when the page was too tall or wide for its tile, which then shows its top or middle. */
  clamped?: 'tall' | 'wide' | null
}

function Stage({
  preview,
  name,
  state,
  noPreview = 'The preview couldn’t be made.',
  clamped,
}: Pick<EvidenceTileProps, 'preview' | 'name' | 'state' | 'noPreview' | 'clamped'>) {
  const image = typeof preview === 'string' ? { src: preview } : preview
  // Keyed by URL, so a replacement preview gets its own attempt, and so does one that returns.
  const [failed, setFailed] = useKeyedState(image?.src ?? '', false)

  if (state === 'preparing') {
    return <Skeleton width="100%" height="100%" />
  }
  if (state === 'failed') {
    return (
      <Placeholder>
        <FailureText>{noPreview}</FailureText>
      </Placeholder>
    )
  }
  if (!image || failed) {
    return (
      <Placeholder>
        <PhotoText aria-hidden="true">▧</PhotoText>
        <PhotoText>{name}</PhotoText>
      </Placeholder>
    )
  }

  return (
    <Image
      {...image}
      $top={clamped === 'tall'}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(() => true)}
    />
  )
}

/** One evidence file. No IDs on the tile; the viewer's Details hold them. */
export function EvidenceTile(props: EvidenceTileProps) {
  const { name, support, note, kind, state, selectable, selected = false } = props
  const meta = [
    kind === 'document' && 'Document',
    props.clamped === 'tall' && 'Tall',
    props.clamped === 'wide' && 'Wide',
    state === 'preparing' ? 'Preparing…' : support,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Tile $selected={selected}>
      <Preview type="button" aria-label={`Open ${name}`} onClick={props.onOpen}>
        <Fill>
          <Stage
            preview={props.preview}
            name={name}
            state={state}
            noPreview={props.noPreview}
            clamped={props.clamped}
          />
        </Fill>
      </Preview>
      {props.handle && <Corner>{props.handle}</Corner>}
      {selectable && (
        <Tick>
          <input
            type="checkbox"
            aria-label={`Select ${name}`}
            checked={selected}
            onChange={(event) => props.onSelect?.(event.target.checked)}
          />
        </Tick>
      )}
      <Caption data-caption>
        <NameRow>
          <span title={name}>{name}</span>
          {props.actions && <CaptionActions>{props.actions}</CaptionActions>}
        </NameRow>
        {/* Always one line, so every tile in a row keeps the same caption height. */}
        <Support>{meta || '\u00a0'}</Support>
      </Caption>
      {state === 'failed' && props.onRetry && (
        <Retry type="button" aria-label={`Retry preview for ${name}`} onClick={props.onRetry}>
          Retry
        </Retry>
      )}
      {(note || props.onNote) && (
        <Note>
          {note}
          {props.onNote && (
            <NoteLink
              type="button"
              aria-label={note ? `Edit note: ${name}` : `Note: ${name}`}
              onClick={props.onNote}
            >
              {note ? 'Edit note' : '＋ Note'}
            </NoteLink>
          )}
        </Note>
      )}
    </Tile>
  )
}

/**
 * Justified rows: each child grows in proportion to its `--tile-ratio`, so a row's previews
 * share one height and full rows end flush. The spacer keeps the last row at the target height.
 */
export function EvidenceGrid({ children }: { children?: ReactNode }) {
  return (
    <Grid>
      {children}
      <RowSpacer data-row-spacer aria-hidden="true" />
    </Grid>
  )
}

const Grid = styled.div`
  /* literal-allowed: the justified rows' target heights, from the photo-framing design */
  --row-height: ${EVIDENCE_ROW.height}px;
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
  ${media.compact} {
    --row-height: ${EVIDENCE_ROW.compactHeight}px;
  }
  & > :not([data-row-spacer]) {
    --basis: calc(var(--tile-ratio, ${4 / 3}) * var(--row-height));
    flex: var(--tile-ratio, ${4 / 3}) 1 var(--basis);
    max-width: calc(var(--basis) * ${EVIDENCE_ROW.maxStretch});
    min-width: 0;
  }
`

const RowSpacer = styled.span`
  flex: 999 1 0;
`

const Tile = styled.div<{ $selected: boolean }>`
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.input};
  background: ${color.surface};
  ${({ $selected }) =>
    $selected &&
    css`
      outline: ${ring.width} solid ${color.accent};
      outline-offset: ${ring.offset};
    `}
`

const Preview = styled.button`
  display: block;
  padding: 0;
  border: 0;
  aspect-ratio: var(--tile-ratio, 4 / 3);
  overflow: hidden;
  background: ${color.photoStage};
  cursor: zoom-in;
  position: relative;
  &:focus-visible {
    outline: none;
  }
  &:focus-visible::after {
    ${photoFocusRing}
  }
`

// Positioned, so the image can never grow its preview's box.
const Fill = styled.span`
  position: absolute;
  inset: 0;
`

const Image = styled(LoadingImage)<{ $top: boolean }>`
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: ${({ $top }) => ($top ? 'top' : 'center')};
`

const Placeholder = styled.span`
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: ${space[2]};
  width: 100%;
  height: 100%;
  padding: ${space[4]};
  & > span:first-child[aria-hidden='true']:not(:only-child) {
    position: absolute;
    inset: 0;
  }
`

const PhotoText = styled.span`
  position: relative;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: ${color.photoFg};
`

const FailureText = styled.span`
  position: relative;
  max-width: 100%;
  font-size: ${typeVar.pill.size};
  line-height: ${typeVar.pill.lineHeight};
  text-align: center;
  overflow-wrap: anywhere;
  color: ${color.photoFg};
`

const overlay = css`
  position: absolute;
  top: ${space[2]};
  border-radius: ${radius.sm};
  background: ${color.photoScrim};
  color: ${color.photoFg};
`

const Corner = styled.span`
  position: absolute;
  top: ${space[2]};
  left: ${space[2]};
  display: flex;
  align-items: flex-start;
  gap: ${space[2]};
  ${media.compact} {
    top: 0;
    left: 0;
  }
`

const Tick = styled.label`
  ${overlay}
  right: ${space[2]};
  display: flex;
  /* On the photo scrim the accent ring would vanish; photo-fg keeps focus visible. */
  input:focus-visible {
    outline-color: ${color.photoFg};
  }
  align-items: center;
  justify-content: center;
  padding: 3px 5px;
  cursor: pointer;
  ${media.compact} {
    min-width: ${size.touch};
    min-height: ${size.touch};
    top: 0;
    right: 0;
  }
`

const Caption = styled.span`
  display: grid;
  gap: ${space[1]};
  padding: ${space[2]} ${space[3]};
  font-size: ${typeVar.pill.size};
  line-height: ${typeVar.pill.lineHeight};
`

const NameRow = styled.span`
  display: flex;
  align-items: center;
  gap: ${space[2]};
  min-width: 0;
  span:first-child {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const CaptionActions = styled.span`
  flex: none;
  /* The menu button keeps its touch size without making the caption taller. */
  margin-top: calc(-1 * ${space[2]});
  margin-right: calc(-1 * ${space[2]});
`

const Support = styled.span`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: ${color.muted};
`

const Retry = styled.button`
  align-self: flex-start;
  margin: 0 ${space[3]} ${space[3]};
  padding: 0;
  border: 0;
  background: none;
  color: ${color.accent};
  font-size: ${typeVar.small.size};
  text-decoration: underline;
  cursor: pointer;
  ${media.compact} {
    min-width: ${size.touch};
    min-height: ${size.touch};
  }
`

const NoteLink = styled.button`
  margin-left: ${space[2]};
  padding: 0;
  border: 0;
  background: none;
  color: ${color.accent};
  font: inherit;
  cursor: pointer;
  &:hover {
    text-decoration: underline;
  }
  ${linkTouchArea}
`

const Note = styled.p`
  margin: 0;
  padding: 0 ${space[3]} ${space[3]};
  font-size: ${typeVar.small.size};
`
