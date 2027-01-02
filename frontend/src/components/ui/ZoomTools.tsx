import type { ReactNode, RefObject } from 'react'
import styled from 'styled-components'
import { color, icon, opacity, radius, ring, size, space, type } from '#/theme/generated/tokens'
import { MinusIcon, PlusIcon } from './icons'
import type { PanZoomHandle } from './PanZoomStage'
import { VisuallyHidden } from './VisuallyHidden'

type ZoomToolsProps = {
  stage: RefObject<PanZoomHandle | null>
  /** The zoom in this frame, as a scale of the fitted picture. */
  shown: number
  /** The zoom once an input has ended, which is announced. */
  settled: number
  max: number
  /** More buttons, after Fit. */
  children?: ReactNode
}

/** The buttons over a zoomable picture's corner: out, in and Fit, with the zoom between them. */
export function ZoomTools({ stage, shown, settled, max, children }: ZoomToolsProps) {
  return (
    <Tools role="group" aria-label="Zoom">
      <ZoomTool
        type="button"
        aria-label="Zoom out"
        // Not disabled, so a control pressed to its limit keeps focus.
        aria-disabled={shown <= 1}
        onClick={() => stage.current?.step(-1)}
      >
        <MinusIcon />
      </ZoomTool>
      <Level>{Math.round(shown * 100)}%</Level>
      <VisuallyHidden aria-live="polite">Zoom {Math.round(settled * 100)}%</VisuallyHidden>
      <ZoomTool
        type="button"
        aria-label="Zoom in"
        aria-disabled={shown >= max}
        onClick={() => stage.current?.step(1)}
      >
        <PlusIcon />
      </ZoomTool>
      <ZoomTool
        type="button"
        $text
        aria-label="Fit to the window"
        onClick={() => stage.current?.fit()}
      >
        Fit
      </ZoomTool>
      {children}
    </Tools>
  )
}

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

/** A button among the zoom buttons. */
export const ZoomTool = styled.button<{ $text?: boolean }>`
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
