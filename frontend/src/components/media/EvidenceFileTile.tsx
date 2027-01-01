import type { ReactNode } from 'react'
import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'
import { previewImage, shownVersion } from '#/media/images'
import { isUnpreviewed, versionStateText } from '#/media/page-extract'
import { CAPTURE_MIN_RATIO, stripTile } from '#/media/photo-frame'
import { belowCondition, EVIDENCE_ROW, EvidenceTile, type PreviewState } from '#/components/ui'
import { breakpoint } from '#/theme/generated/tokens'

type EvidenceFileTileProps = {
  batchId: string
  evidence: MediaEvidenceDto
  /** The file's distinguishing name when two files share a label. */
  name: string
  /** What the file supports, such as "2 lots". */
  support?: string
  selectable: boolean
  selected: boolean
  onSelect: (selected: boolean) => void
  onOpen: () => void
  handle?: ReactNode
  onNote?: () => void
  actions?: ReactNode
}

function previewState(version: MediaVersionDto | undefined): PreviewState {
  if (!version || version.state === 'queued') {
    return 'preparing'
  }

  return version.state === 'ready' ? 'ready' : 'failed'
}

function readyPage(evidence: MediaEvidenceDto) {
  const version = shownVersion(evidence)
  return version?.state === 'ready' ? version.pages[0] : undefined
}

/** The file's tile in Capture's rows: its preview ratio, clamped to what a tile can show. */
export function fileTileShape(evidence: MediaEvidenceDto) {
  return stripTile(readyPage(evidence), CAPTURE_MIN_RATIO)
}

// A tile is at most its ratio × row height, stretched by the row's limit.
function tileSizes(ratio: number) {
  const width = (height: number) => `${Math.ceil(ratio * height * EVIDENCE_ROW.maxStretch)}px`

  return `${belowCondition(breakpoint.compact)} ${width(EVIDENCE_ROW.compactHeight)}, ${width(EVIDENCE_ROW.height)}`
}

/** One evidence file on Capture; crop, rotation, download and identity are in its viewer. */
export function EvidenceFileTile(props: EvidenceFileTileProps) {
  const { batchId, evidence, name } = props
  const version = shownVersion(evidence)
  const page = readyPage(evidence)
  const shape = fileTileShape(evidence)

  return (
    <EvidenceTile
      preview={page ? previewImage(batchId, page, 'card', tileSizes(shape.ratio)) : undefined}
      name={name}
      support={props.support}
      note={evidence.note?.text}
      kind={version?.media_type === 'application/pdf' ? 'document' : 'photo'}
      state={previewState(version)}
      noPreview={
        version && isUnpreviewed(version) ? `This file is ${versionStateText(version)}.` : undefined
      }
      selectable={props.selectable}
      selected={props.selected}
      onSelect={props.onSelect}
      onOpen={props.onOpen}
      handle={props.handle}
      onNote={props.onNote}
      actions={props.actions}
      clamped={shape.clamped}
    />
  )
}
