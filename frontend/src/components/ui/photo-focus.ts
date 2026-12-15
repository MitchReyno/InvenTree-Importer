import { css } from 'styled-components'

import { color, radius, ring, space } from '#/theme/generated/tokens'

/**
 * The keyboard focus ring for a focusable photo surface, for a positioned box's `::after`.
 * It sits inside the box, which may clip, in photo-fg between photo-stage bands, so it reads on
 * any picture; the accent ring is too dark on the photo stage.
 */
export const photoFocusRing = css`
  content: '';
  position: absolute;
  inset: ${space[2]};
  border: 2px solid ${color.photoFg};
  border-radius: ${radius.sm};
  box-shadow:
    0 0 0 ${ring.width} ${color.photoStage},
    inset 0 0 0 ${ring.width} ${color.photoStage};
  pointer-events: none;
`
