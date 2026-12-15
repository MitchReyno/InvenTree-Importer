import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react'
import {
  TransformComponent,
  TransformWrapper,
  type ReactZoomPanPinchRef,
} from 'react-zoom-pan-pinch'
import styled from 'styled-components'

import { createPanZoomController, type PanZoomOptions } from '#/media/pan-zoom-controller'
import type { Size } from '#/media/photo-frame'
import { pixelBox, type ZoomRange } from '#/media/zoom'

/** What a preview can ask of its stage: the zoom buttons. */
export interface PanZoomHandle {
  step: (direction: 1 | -1) => void
  fit: () => void
}

type DataAttributes = { [key: `data-${string}`]: string | boolean | undefined }

interface Props extends DataAttributes {
  ref?: Ref<PanZoomHandle>
  label: string
  role: 'group' | 'region'
  tabIndex: number
  range: ZoomRange
  levels: readonly number[]
  /**
   * The fitted picture box at zoom 1, or null until the preview knows it; zoom waits for it. It is
   * rounded to whole pixels (`pixelBox`), and one with no area counts as none.
   */
  content: Size | null
  /** Changes for new content (another page, a retry, another picture), which starts at Fit. */
  contentKey: string
  /** Starts a document at its top, and Fit returns it there. */
  alignTop?: boolean
  disabled?: boolean
  /** The stage's size, now and whenever it changes; the preview fits its picture to it. */
  onResize: (stage: Size) => void
  /** The zoom shown in this frame, and whether the picture is where it started. */
  onZoom: (shown: number, atStart: boolean) => void
  /** The zoom once an input has ended, snapped at the ends (design D3). */
  onSettle: (settled: number) => void
  className?: string
  children: ReactNode
}

/** Ctrl-wheel zoom is ours: the library's own is too coarse (design O5). */
const LIBRARY_WHEEL = { disabled: true }
const TRACKPAD_PANNING = { disabled: false }
const PINCH = { disabled: false }
const KEYBOARD = { disabled: true }
/** Fit ↔ 200 %: `step` is added to the scale (design O7). */
const DOUBLE_CLICK = { mode: 'toggle', step: 1 } as const
/** No bounce past the range: the transform never leaves it. */
const ZOOM_ANIMATION = { size: 0 }
const WRAPPER_STYLE = { width: '100%', height: '100%' }

/**
 * A zoomable preview's stage: `react-zoom-pan-pinch` renders, pans, flings and handles touch and
 * double-clicks; the controller owns the wheel, Safari's pinch, settling, the buttons and the keys
 * (design D1–D5).
 */
export function PanZoomStage({
  ref,
  label,
  role,
  tabIndex,
  range,
  levels,
  content: given,
  contentKey,
  alignTop = false,
  disabled = false,
  onResize,
  onZoom,
  onSettle,
  className,
  children,
  ...data
}: Props) {
  const content = pixelBox(given)
  const library = useRef<ReactZoomPanPinchRef>(null)
  const stage = useRef<HTMLDivElement | null>(null)
  const latest = useRef<PanZoomOptions & { onResize: Props['onResize'] }>({
    range,
    levels,
    content,
    alignTop,
    disabled,
    onZoom,
    onSettle,
    onResize,
  })
  const [controller] = useState(() =>
    createPanZoomController(
      () => latest.current,
      () => library.current,
    ),
  )

  useLayoutEffect(() => {
    latest.current = { range, levels, content, alignTop, disabled, onZoom, onSettle, onResize }
    controller.refresh()
  })

  const mounted = content !== null
  useLayoutEffect(() => {
    // The library remounts for new content, or when the content comes back after it had no box;
    // nothing in progress carries over to the new instance.
    controller.reset()
  }, [controller, contentKey, mounted])

  useImperativeHandle(ref, () => ({ step: controller.step, fit: controller.fit }), [controller])

  useEffect(() => {
    // The library rebuilds its setup from props in its own passive effect, which runs before this
    // one in the same commit; a press's input mode must outlast that until its first move.
    controller.applyInputMode()
  })

  useLayoutEffect(() => {
    const instance = library.current?.instance
    if (!mounted || !instance) {
      return
    }
    // Every applied transform, the library's own initial placement included, which the
    // `onTransform` prop misses.
    controller.library.onTransform(instance.state)
    return instance.onTransform((state) => controller.library.onTransform(state))
  }, [controller, contentKey, mounted])

  // Binds the stage's listeners and reports its size, now and on every resize.
  const bindStage = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) {
        return
      }
      stage.current = element
      const unbind = controller.bind(element)

      const report = () =>
        latest.current.onResize({ width: element.clientWidth, height: element.clientHeight })

      report()
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report)
      observer?.observe(element)
      return () => {
        observer?.disconnect()
        unbind()
        if (stage.current === element) {
          stage.current = null
        }
      }
    },
    [controller],
  )

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (controller.key(event.nativeEvent)) {
      event.preventDefault()
    }
  }

  function handleMouseDown(event: MouseEvent<HTMLDivElement>) {
    // The library prevents the press's default, which also stops focus; a press focuses the stage.
    if (event.button === 0) {
      stage.current?.focus({ preventScroll: true })
    }
  }

  return (
    <Stage
      ref={bindStage}
      role={role}
      tabIndex={tabIndex}
      aria-label={label}
      className={className}
      onKeyDown={handleKeyDown}
      onMouseDown={handleMouseDown}
      data-pan-zoom-stage
      {...data}
    >
      {/* Until it has a box to fit, such as in a hidden panel, the content shows as it is. */}
      {!content && children}
      {content && (
        <TransformWrapper
          key={contentKey}
          ref={library}
          disabled={disabled}
          minScale={range.min}
          maxScale={range.max}
          limitToBounds
          centerOnInit
          centerZoomedOut
          initialPositionY={alignTop ? 'top' : undefined}
          zoomAnimation={ZOOM_ANIMATION}
          wheel={LIBRARY_WHEEL}
          trackPadPanning={TRACKPAD_PANNING}
          panning={{
            disabled,
            allowMiddleClickPan: false,
            allowRightClickPan: false,
            releaseAtBounds: true,
          }}
          pinch={PINCH}
          doubleClick={{ ...DOUBLE_CLICK, disabled }}
          keyboard={KEYBOARD}
          onZoomStart={controller.library.onZoomStart}
          onZoomStop={controller.library.onZoomStop}
          onPinchStart={controller.library.onPinchStart}
          onPinchStop={controller.library.onPinchStop}
          onPanningStart={controller.library.onPanningStart}
          onPanningStop={controller.library.onPanningStop}
        >
          <TransformComponent
            wrapperStyle={WRAPPER_STYLE}
            contentStyle={{ width: content.width, height: content.height }}
          >
            {children}
          </TransformComponent>
        </TransformWrapper>
      )}
    </Stage>
  )
}

const Stage = styled.div`
  position: relative;
  overflow: hidden;
  &[data-pan='ready'] {
    cursor: grab;
  }
  &[data-pan='dragging'] {
    cursor: grabbing;
    user-select: none;
  }
`
