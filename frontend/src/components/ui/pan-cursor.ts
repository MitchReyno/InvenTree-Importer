import { css } from 'styled-components'

/** The hand over a scroller `usePanZoom` drives: open while it can be dragged, closed during a pan. */
export const panCursor = css`
  &[data-pan='ready'] {
    cursor: grab;
  }
  &[data-pan='dragging'] {
    cursor: grabbing;
    user-select: none;
  }
`
