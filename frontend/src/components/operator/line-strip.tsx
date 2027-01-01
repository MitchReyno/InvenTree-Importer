import styled, { css } from 'styled-components'
import { FOOTER_CLEARANCE, media } from '#/components/ui'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'

export const linePill = css`
  flex: none;
  margin-left: auto;
  padding: ${space[1]} ${space[4]};
  border-radius: ${radius.pill};
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.bodyStrong.weight};
`

/** Keeps a line and its controls clear of the sticky footer when focus scrolls to them. */
export const clearOfFooter = css`
  &,
  a,
  button,
  textarea {
    scroll-margin-bottom: calc(var(${FOOTER_CLEARANCE}, 0px) + ${space[4]});
  }
`

/** What a line is, beside its icon. */
export const LineKind = styled.span`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: ${space[2]};
  color: var(--line-tone);
  font-weight: ${typeVar.bodyStrong.weight};
  svg {
    flex: none;
    width: 13px;
    height: 13px;
  }
`

export const LineButton = styled.button`
  ${linePill}
  border: 1px solid currentColor;
  background: ${color.surface};
  color: var(--line-tone);
  font-family: inherit;
  cursor: pointer;
  ${media.compact} {
    min-height: ${size.touch};
  }
`

/** The tinted line that says what a value or a lot waits for; `data-tone` sets its colour. */
export const LineStrip = styled.div`
  display: flex;
  box-sizing: border-box;
  align-items: center;
  gap: ${space[4]};
  width: 100%;
  min-width: 0;
  padding: ${space[2]} ${space[2]} ${space[2]} ${space[4]};
  border: 0;
  border-radius: ${radius.sm};
  background: var(--line-ground);
  color: ${color.fg};
  font: inherit;
  font-size: ${typeVar.small.size};
  text-align: left;
  &[data-tone='question'] {
    --line-tone: ${color.accent};
    --line-on: ${color.onAccent};
    --line-ground: ${color.accentWeak};
  }
  &[data-tone='hold'] {
    --line-tone: ${color.hold};
    --line-on: ${color.onHold};
    --line-ground: ${color.holdWeak};
  }
  &[data-tone='quiet'] {
    --line-tone: ${color.muted};
    --line-on: ${color.surface};
    --line-ground: ${color.surface2};
  }
  button& {
    cursor: pointer;
    ${media.compact} {
      min-height: ${size.touch};
    }
  }
`
