import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import styled, { css } from 'styled-components'
import {
  Button,
  DebugDetails,
  LoadingImage,
  media,
  PanZoomStage,
  PhotoBackdrop,
  photoFocusRing,
  Small,
  type PanZoomHandle,
  VisuallyHidden,
} from '#/components/ui'
import { ChoicePicker, Label, Select } from '#/forms'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import type { MediaEvidenceDto, MediaSnapshotDto } from '@invimport/contracts'
import {
  evidenceFromHash,
  withEvidence,
  type EvidenceSelection,
} from '#/operator/evidence-location'
import { documentPage } from '@invimport/contracts/media'
import { versionKindText, versionStateText } from '#/media/page-extract'
import { fullPreview, needsFullResolution, previewImage } from '#/media/images'
import {
  mediaDisplayLabels,
  mediaIdentityLabels,
  type MediaIdentityLabels,
} from '#/media/identity-labels'
import { MediaNoteSummary } from '#/components/media/MediaNoteSummary'
import { batchHref } from '#/navigation/batch-route'
import { useDevicePixelRatio } from '#/browser/useDevicePixelRatio'
import { pageShape, STRIP_MIN_STAGE, viewerFit, type Size } from '#/media/photo-frame'
import { pixelBox, requestZoom } from '#/media/zoom'
import { useKeyedState } from '#/media/useKeyedState'

/** The narrowest viewer that places a rail beside a portrait page rather than below it. */
const RAIL_BESIDE_MIN_WIDTH = 560
/** Zoom as a scale of the fitted size; the buttons step between these levels. */
const ZOOM_LEVELS = [1, 1.5, 2, 2.5, 3]
const ZOOM_RANGE = { min: 1, max: 3 }

interface Props {
  batchId: string
  lotId?: string
  evidence: MediaEvidenceDto[]
  groups?: MediaSnapshotDto['groups']
  unavailable?: boolean
  /** Names numbered across the whole snapshot, so a file reads the same here as in Capture. */
  labels?: MediaIdentityLabels
  /** Shown beside a portrait or document page when there is room, otherwise after the controls. */
  rail?: ReactNode
  /** The version to open on, when nothing in the URL names one. */
  initialVersionId?: string
}

/** A callback ref that reports an element's size now and whenever it resizes. */
function observed(report: (element: HTMLElement) => void) {
  return (element: HTMLElement | null) => {
    if (!element) {
      return
    }
    report(element)
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => report(element))
    observer.observe(element)
    return () => observer.disconnect()
  }
}

/**
 * The fit at zoom 1. A viewer not laid out yet, such as one in a closed panel, has no height to
 * fit; it fits by width until it is measured.
 */
function fitPage(stage: Size, page: Size) {
  if (stage.height > 0) {
    return viewerFit(stage, page)
  }
  const height = Math.round((stage.width * page.height) / page.width)
  return { width: stage.width, height, stageHeight: 0, scrolls: false }
}

type Selection = EvidenceSelection

/** The zoom of one page, retry and stage; any new one starts again at Fit. */
interface ZoomState {
  shown: number
  atStart: boolean
  settled: number
}

const AT_FIT: ZoomState = { shown: 1, atStart: true, settled: 1 }

/** The request level of the last source that loaded, for one page and retry (design D6). */
interface LoadedLevel {
  level: number
  /** The source the browser decoded, which a failed upgrade falls back to. */
  src: string
  /** An upgrade past it failed, so the image stays on `src`. */
  capped: boolean
}

function firstPage(evidence: MediaEvidenceDto, versionId?: string): Selection | null {
  const version = versionId
    ? evidence.versions.find((item) => item.id === versionId)
    : evidence.versions.find((item) => item.state === 'ready' && item.pages.length > 0)
  const page = version?.state === 'ready' ? version.pages[0] : undefined
  return version && page
    ? {
        evidenceId: evidence.id,
        versionId: version.id,
        page: page.page,
        previewId: page.preview_id,
      }
    : null
}

/** A selected retained page stays pinned even when polling adds or removes versions. */
export function EvidenceViewer({
  batchId,
  lotId,
  evidence,
  groups = [],
  unavailable = false,
  labels: snapshotLabels,
  rail,
  initialVersionId,
}: Props) {
  const [invalidLink, setInvalidLink] = useState(() =>
    Boolean(lotId && evidenceFromHash(location.hash) === null),
  )
  const [selected, setSelected] = useState<Selection | null>(() => {
    if (lotId) {
      const linked = evidenceFromHash(location.hash)
      if (linked !== undefined) {
        return linked
      }
    }
    for (const item of evidence) {
      const page = initialVersionId ? firstPage(item, initialVersionId) : null
      if (page) {
        return page
      }
    }
    for (const item of evidence) {
      const page = firstPage(item)
      if (page) {
        return page
      }
    }
    return null
  })
  const stageHandle = useRef<PanZoomHandle>(null)
  // The area the image can fill at Fit: the stage's width and the unshortened sizer's height,
  // never the stage a strip shortens. Measured before paint; the image waits for the width so its
  // first request is already the right size.
  const [stageWidth, setStageWidth] = useState<number | null>(null)
  const [stageHeight, setStageHeight] = useState(0)
  const [rootWidth, setRootWidth] = useState(0)
  const measureSizer = useMemo(
    () => observed((element) => setStageHeight(element.clientHeight)),
    [],
  )
  const measureRoot = useMemo(() => observed((element) => setRootWidth(element.clientWidth)), [])
  // Moving between displays changes density without resizing.
  const density = useDevicePixelRatio()
  const [failedPreview, setFailedPreview] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const labels = snapshotLabels ?? mediaDisplayLabels(evidence)
  const identities = mediaIdentityLabels(evidence)
  const source = evidence.find((item) => item.id === selected?.evidenceId)
  const version = source?.versions.find((item) => item.id === selected?.versionId)
  const page = version?.pages.find(
    (item) => item.page === selected?.page && item.preview_id === selected.previewId,
  )
  const available = version?.state === 'ready' && page !== undefined
  const failed = selected !== null && failedPreview === selected.previewId
  const sourceUnavailable = selected !== null && (!source || !version)
  const shape = available ? pageShape(page) : null
  const fit =
    available && stageWidth !== null
      ? fitPage({ width: stageWidth, height: stageHeight }, page)
      : null
  const beside =
    rail !== undefined &&
    (shape === 'portrait' || shape === 'document') &&
    rootWidth >= RAIL_BESIDE_MIN_WIDTH
  let railPlacement: 'beside' | 'below' | undefined
  if (rail !== undefined) {
    railPlacement = beside ? 'beside' : 'below'
  }
  const contentKey = page ? `${page.preview_id}:${loadAttempt}` : ''
  // A new page or retry starts with no level loaded, even on a page that loaded before.
  const [loadedLevel, setLoaded] = useKeyedState<LoadedLevel | null>(contentKey, null)
  // Each mount of the stage, and of its picture, starts at Fit, so its zoom does too, even on a
  // page it showed before.
  const stageContent = fit && !failed ? { width: fit.width, height: fit.height } : null
  const [zoom, setZoom] = useKeyedState(
    `${contentKey}:${beside}:${pixelBox(stageContent) !== null}`,
    AT_FIT,
  )
  // The browser picks its source by the settled zoom's step, so a zoom refetches once it ends.
  const requested = loadedLevel?.capped
    ? Math.min(requestZoom(zoom.settled), loadedLevel.level)
    : requestZoom(zoom.settled)

  function showZoom(shown: number, atStart: boolean) {
    setZoom((current) => ({ ...current, shown, atStart }))
  }

  function settleZoom(settled: number) {
    setZoom((current) => ({ ...current, settled }))
  }

  function handleLoad(event: React.SyntheticEvent<HTMLImageElement>) {
    const image = event.currentTarget
    const src = image.currentSrc || image.src
    setLoaded((current) => (current?.capped ? current : { level: requested, src, capped: false }))
  }

  function handleError() {
    // An upgrade that fails keeps the image that loaded; only a page that never loaded, or whose
    // kept image fails too, fails.
    if (loadedLevel && !loadedLevel.capped && page) {
      setLoaded(() => ({ ...loadedLevel, capped: true }))
    } else if (page) {
      setFailedPreview(page.preview_id)
    }
  }

  useEffect(() => {
    if (
      lotId &&
      selected &&
      location.hash.split('?')[0] === batchHref(batchId, { tab: 'review', view: 'lots', lotId }) &&
      evidenceFromHash(location.hash) === undefined
    ) {
      history.replaceState(null, '', withEvidence(location.hash, selected))
    }
  }, [batchId, lotId, selected])

  useEffect(() => {
    if (!lotId) {
      return
    }

    function acceptInspectionRoute() {
      // The application guard restores a protected draft URL synchronously first.
      queueMicrotask(() => {
        if (
          location.hash.split('?')[0] !== batchHref(batchId, { tab: 'review', view: 'lots', lotId })
        ) {
          return
        }
        const linked = evidenceFromHash(location.hash)
        let next = linked ?? null
        if (linked === undefined) {
          for (const item of evidence) {
            const page = firstPage(item)
            if (page) {
              next = page
              break
            }
          }
        }
        if (linked === undefined && next) {
          history.replaceState(null, '', withEvidence(location.hash, next))
        }
        setInvalidLink(linked === null)
        if (JSON.stringify(next) !== JSON.stringify(selected)) {
          setSelected(next)
          setFailedPreview(null)
        }
      })
    }

    addEventListener('hashchange', acceptInspectionRoute)
    addEventListener('popstate', acceptInspectionRoute)
    return () => {
      removeEventListener('hashchange', acceptInspectionRoute)
      removeEventListener('popstate', acceptInspectionRoute)
    }
  }, [batchId, lotId, evidence, selected])

  function selectPage(selection: Selection) {
    setSelected(selection)
    setInvalidLink(false)
    setFailedPreview(null)
    if (
      lotId &&
      location.hash.split('?')[0] === batchHref(batchId, { tab: 'review', view: 'lots', lotId })
    ) {
      history.replaceState(null, '', withEvidence(location.hash, selection))
    }
  }

  function chooseVersion(value: string) {
    if (!value) {
      return
    }
    for (const item of evidence) {
      const selection = firstPage(item, value)
      if (selection) {
        selectPage(selection)
        return
      }
    }
  }

  function choosePage(value: number) {
    const next = version?.pages.find((item) => item.page === value)
    if (source && version && next) {
      selectPage({
        evidenceId: source.id,
        versionId: version.id,
        page: next.page,
        previewId: next.preview_id,
      })
    }
  }

  return (
    <Viewer
      ref={measureRoot}
      aria-label="Retained evidence viewer"
      data-evidence-viewer
      data-rail={railPlacement}
      $beside={beside}
    >
      {unavailable && (
        <Notice role="status">
          Current media status is unavailable. This is the last retained snapshot.
        </Notice>
      )}
      <Main>
        {available && source && version && page ? (
          <>
            <StageArea>
              <Sizer ref={measureSizer} aria-hidden="true" data-stage-sizer />
              <Stage
                data-viewer-stage
                style={
                  shape === 'strip' && fit?.stageHeight ? { height: fit.stageHeight } : undefined
                }
              >
                {fit && !failed && (
                  <PhotoBackdrop
                    {...(needsFullResolution(page, fit.width, 1, density)
                      ? fullPreview(batchId, page)
                      : previewImage(batchId, page, 'viewer', `${Math.ceil(fit.width)}px`))}
                    alt=""
                    aria-hidden="true"
                    decoding="async"
                  />
                )}
                {failed && (
                  <Missing>
                    <span aria-hidden="true">▧</span>
                    {labels.versions.get(version.id) ?? source.label}
                  </Missing>
                )}
                <ViewerStage
                  // A stage the rail narrows is measured again before it paints.
                  // TODO(#615): a resize that moves the rail remounts this, losing focus and zoom.
                  key={String(beside)}
                  ref={stageHandle}
                  role="group"
                  tabIndex={0}
                  label="Evidence image; pinch or ctrl+scroll to zoom, scroll or drag to move"
                  range={ZOOM_RANGE}
                  levels={ZOOM_LEVELS}
                  content={stageContent}
                  contentKey={contentKey}
                  alignTop={fit?.scrolls === true}
                  disabled={!fit || failed}
                  onResize={(stage) => setStageWidth(stage.width)}
                  onZoom={showZoom}
                  onSettle={settleZoom}
                  data-viewer-scroller
                >
                  {fit && !failed && (
                    <PreviewImage
                      key={contentKey}
                      style={{ width: fit.width, height: fit.height }}
                      decoding="async"
                      draggable={false}
                      {...(loadedLevel?.capped
                        ? { src: loadedLevel.src }
                        : needsFullResolution(page, fit.width, requested, density)
                          ? fullPreview(batchId, page)
                          : previewImage(
                              batchId,
                              page,
                              'viewer',
                              fit.width ? `${Math.ceil(fit.width * requested)}px` : undefined,
                            ))}
                      alt={`${labels.versions.get(version.id) ?? source.label} · page ${documentPage(version, page.page)}`}
                      onLoad={handleLoad}
                      onError={handleError}
                    />
                  )}
                </ViewerStage>
              </Stage>
            </StageArea>
            {failed && (
              <div role="alert">
                <Small>The selected preview could not be loaded.</Small>
                <Button
                  type="button"
                  onClick={() => {
                    setFailedPreview(null)
                    setLoadAttempt((value) => value + 1)
                  }}
                >
                  Retry selected preview
                </Button>
              </div>
            )}
            <DebugDetails label="Preview source">
              <p>
                {page.width} × {page.height} source pixels · {versionKindText(version)}. Zoom
                enlarges the retained preview; it does not change the source.
              </p>
            </DebugDetails>
          </>
        ) : (
          <Empty role="status">
            {invalidLink
              ? 'The evidence link is incomplete or invalid. Choose a retained source explicitly; no replacement has been substituted.'
              : selected
                ? 'The selected source, version or page is unavailable. Choose another explicitly; no replacement has been substituted.'
                : 'No preview selected. Choose a ready retained source below, or add evidence in Capture.'}
          </Empty>
        )}
        <ChoicePicker
          label="Evidence source and version"
          noun="versions"
          placeholder={
            sourceUnavailable
              ? 'Selected source unavailable — choose explicitly'
              : 'Choose retained evidence'
          }
          choices={evidence.flatMap((item) =>
            item.versions.map((value) => ({
              value: value.id,
              label: `${labels.versions.get(value.id) ?? ''}${value.state !== 'ready' ? ` · ${versionStateText(value)}` : ''}`,
              disabled: value.state !== 'ready' || value.pages.length === 0,
            })),
          )}
          value={version && source ? version.id : ''}
          onChange={chooseVersion}
        />
        {version && source && (
          <Controls>
            <Label>
              Document page
              <Select
                value={page?.page ?? ''}
                onChange={(event) => choosePage(Number(event.target.value))}
              >
                {!page && <option value="">Selected page unavailable</option>}
                {version.pages.map((value) => (
                  <option key={value.page} value={value.page}>
                    Page {documentPage(version, value.page)}
                  </option>
                ))}
              </Select>
            </Label>
            <Zoom aria-label="Evidence zoom">
              <Button
                type="button"
                disabled={!available || failed || zoom.shown <= ZOOM_RANGE.min}
                onClick={() => stageHandle.current?.step(-1)}
                aria-label="Zoom out"
              >
                −
              </Button>
              <Small>{Math.round(zoom.shown * 100)}%</Small>
              <VisuallyHidden aria-live="polite">
                Zoom {Math.round(zoom.settled * 100)}%
              </VisuallyHidden>
              <Button
                type="button"
                disabled={!available || failed || zoom.shown >= ZOOM_RANGE.max}
                onClick={() => stageHandle.current?.step(1)}
                aria-label="Zoom in"
              >
                +
              </Button>
              <Button
                type="button"
                disabled={!available || failed || zoom.atStart}
                onClick={() => stageHandle.current?.fit()}
              >
                Fit
              </Button>
            </Zoom>
          </Controls>
        )}
      </Main>
      {rail !== undefined && <Rail>{rail}</Rail>}
      <Rest>
        {groups
          .filter((group) => evidence.some((item) => item.group_id === group.id))
          .map((group) => (
            <MediaNoteSummary key={group.id} title={`Group ${group.label}`} note={group.note} />
          ))}
        {evidence
          .filter((item) => item.note)
          .map((item) => (
            <MediaNoteSummary
              key={item.id}
              title={labels.evidence.get(item.id) ?? item.label}
              note={item.note}
            />
          ))}
        <DebugDetails
          label="Evidence identities"
          rows={evidence.flatMap((item) =>
            item.versions.map((value) => ({
              label: labels.versions.get(value.id) ?? value.id,
              value: identities.versions.get(value.id),
            })),
          )}
        />
      </Rest>
    </Viewer>
  )
}

const Notice = styled(Small)``
const Main = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`
const Rail = styled.div`
  min-width: 0;
`
const Rest = styled.div`
  display: grid;
  gap: ${space[4]};
  &:empty {
    display: none;
  }
`
const Viewer = styled.section<{ $beside: boolean }>`
  display: grid;
  gap: ${space[4]};
  margin-bottom: ${space[6]};
  min-width: 0;
  ${({ $beside }) =>
    $beside &&
    css`
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      column-gap: ${space[8]};
      align-items: start;
      ${Notice}, ${Rest} {
        grid-column: 1 / -1;
      }
      ${Main} {
        grid-column: 1;
      }
      ${Rail} {
        grid-column: 2;
      }
    `}
`
const Controls = styled.div`
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: ${space[4]};
  > label {
    flex: 1;
    min-width: 110px;
  }
`
const Zoom = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  button {
    padding: ${space[3]} ${space[5]};
    min-width: ${size.touch};
  }
`
/** A preview that failed to load: the file's name on the stage, never a broken image. */
const Missing = styled.div`
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: ${space[4]};
  color: ${color.photoFg};
  font-size: ${typeVar.small.size};
  span {
    font-size: ${typeVar.h1.size};
  }
`

const normalStageHeight = css`
  height: clamp(240px, 40vw, 460px);
  ${media.compact} {
    height: 280px;
  }
`
// Positioned so it holds no space: a strip's shorter stage then sets the column's height.
const StageArea = styled.div`
  position: relative;
  /* The sizer is a normal stage tall; a strip's shorter stage must not scroll past it. */
  overflow: clip;
`
const Sizer = styled.div`
  position: absolute;
  inset: 0 0 auto;
  ${normalStageHeight}
  visibility: hidden;
  pointer-events: none;
`
const Stage = styled.div`
  position: relative;
  ${normalStageHeight}
  min-height: ${STRIP_MIN_STAGE}px;
  overflow: hidden;
  background: ${color.photoStage};
  border-radius: ${radius.card};
  /* Drawn over the image so the border never changes the area it fills. */
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    border: 1px solid ${color.lineStrong};
    border-radius: inherit;
    pointer-events: none;
  }
  /* The scroller fills the stage, so the stage's overlay shows its keyboard focus. */
  &:has([data-viewer-scroller]:focus-visible)::after {
    ${photoFocusRing}
  }
`
const ViewerStage = styled(PanZoomStage)`
  position: absolute;
  inset: 0;
  &:focus-visible {
    outline: none;
  }
`
const PreviewImage = styled(LoadingImage)`
  display: block;
  max-width: none;
  user-select: none;
`
const Empty = styled.div`
  padding: ${space[12]} ${space[6]};
  background: ${color.surface2};
  color: ${color.muted};
  border-radius: ${radius.card};
  line-height: ${typeVar.body.lineHeight};
`
