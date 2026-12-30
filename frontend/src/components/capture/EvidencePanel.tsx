import { useCallback, useRef, useState, type ReactNode } from 'react'
import { DebugDetails, Summary, raisedOnField } from '#/components/ui'
import type { Snapshot } from '#/capture/types'
import styled from 'styled-components'
import { color, radius, ring, space, type } from '#/theme/generated/tokens'
import { MediaWorkspace, type EvidenceFilesHandle } from '#/components/media/MediaWorkspace'
import type { OperatorReviewDto } from '@invimport/contracts'
import { CaptureActions } from './CaptureActions'
import { EvidenceNoteForm } from './EvidenceNoteForm'
import { HumanNote } from './HumanNote'
import { useApiClients, useBatchCommands } from '#/context'
import { usePastedFiles } from '#/browser/usePastedFiles'
import { MEDIA_UNAVAILABLE_REASON } from '#/media/upload-gate'
import { useFileDrop } from '#/components/media/useFileDrop'
import { useSlotFileDrop } from '#/components/media/useSlotFileDrop'
import { RefusedFilesNotice } from '#/components/media/RefusedFilesNotice'

type Props = {
  batch: Snapshot
  review?: OperatorReviewDto
  frozen: boolean
  onMediaDirtyChange: (dirty: boolean) => void
  onNoteDirtyChange: (dirty: boolean) => void
  /** Receives the element where Batch settings draws the batch notes field. */
  notesSlot?: (element: HTMLElement | null) => void
  /** Shown right after the capture actions, such as the phone's lots glance. */
  afterActions?: ReactNode
  /** A photo the address names, whose viewer opens on arrival. */
  photoId?: string
  /** The version of it the viewer opens at. */
  versionId?: string
}

/** Evidence actions, groups and batch notes; it no longer depends on a selected subject. */
export function EvidencePanel({
  batch,
  frozen,
  review,
  onMediaDirtyChange,
  onNoteDirtyChange,
  notesSlot,
  afterActions,
  photoId,
  versionId,
}: Props) {
  const { edit, reload } = useBatchCommands()
  const { media } = useApiClients()
  const [writing, setWriting] = useState(false)
  // Notes and media each advance the revision; one owner's save must not remount the other's draft.
  const [mediaDirty, setMediaDirty] = useState(false)
  const [noteDirty, setNoteDirty] = useState(false)
  const reportMedia = useCallback(
    (dirty: boolean) => {
      setMediaDirty(dirty)
      onMediaDirtyChange(dirty)
    },
    [onMediaDirtyChange],
  )
  const reportNote = useCallback(
    (dirty: boolean) => {
      setNoteDirty(dirty)
      onNoteDirtyChange(dirty)
    },
    [onNoteDirtyChange],
  )
  const notes = batch.notes
  const latestNote = notes.at(-1)

  const writeNote = () => setWriting(true)

  // Files dropped on the panel outside any group go to Ungrouped through the media workspace.
  // Without media storage they are still taken, so the browser doesn't open them in place of
  // Capture, and refused with the reason, as pasted ones are.
  const mediaFiles = useRef<EvidenceFilesHandle>(null)
  const [refusedFiles, setRefusedFiles] = useState(false)
  const panelDrop = useFileDrop(
    (files) => {
      if (mediaFiles.current) {
        mediaFiles.current.add(files)
      } else {
        setRefusedFiles(true)
      }
    },
    () => mediaFiles.current?.accepts() ?? false,
  )
  usePastedFiles(() => setRefusedFiles(true), !media)
  const panel = useRef<HTMLElement>(null)
  const [notesElement, setNotesElement] = useState<HTMLElement | null>(null)
  useSlotFileDrop(notesElement, panel, panelDrop.handlers)
  const attachNotes = useCallback(
    (element: HTMLElement | null) => {
      setNotesElement(element)
      notesSlot?.(element)
    },
    [notesSlot],
  )

  return (
    <EvidenceArea
      ref={panel}
      data-area="context"
      aria-labelledby="evidence"
      data-drop={panelDrop.over ? 'over' : undefined}
      {...panelDrop.handlers}
    >
      {media && (
        <MediaWorkspace
          ref={mediaFiles}
          review={review}
          reload={reload}
          onWriteNote={writeNote}
          noteDisabled={frozen || writing || mediaDirty}
          batch={batch}
          client={media}
          disabled={frozen || noteDirty}
          onDirtyChange={reportMedia}
          captureEdit={edit}
          headingId="evidence"
          afterActions={afterActions}
          photoId={photoId}
          versionId={versionId}
        />
      )}
      {!media && (
        <CaptureActions
          mediaDisabled
          noteDisabled={frozen || writing}
          writeNote={writeNote}
          takePhotos={() => undefined}
          addDocument={() => undefined}
          unavailable
        />
      )}
      {!media && refusedFiles && (
        <RefusedFilesNotice
          reason={MEDIA_UNAVAILABLE_REASON}
          onDismiss={() => setRefusedFiles(false)}
        />
      )}
      {!media && afterActions}
      {!media && <EvidenceLabel id="evidence">Evidence</EvidenceLabel>}
      {writing && (
        <EvidenceNoteForm
          disabled={frozen || mediaDirty}
          edit={edit}
          onDirtyChange={reportNote}
          onClose={() => setWriting(false)}
        />
      )}
      {notesSlot && <div ref={attachNotes} />}
      {latestNote && <HumanNote note={latestNote} batch={batch} />}
      {notes.length > 1 && (
        <details>
          <Summary>Earlier human notes · {notes.length - 1}</Summary>
          {notes.slice(0, -1).map((n) => (
            <HumanNote key={n.id} note={n} batch={batch} />
          ))}
        </details>
      )}
      <DebugDetails
        label="Retained source identity"
        rows={[
          { label: 'Original source', value: batch.source_id },
          ...batch.lots
            .filter((l) => !l.retired)
            .map((l) => ({
              label: `${l.label} contribution`,
              value: l.contribution_key,
              key: l.id,
            })),
        ]}
      />
    </EvidenceArea>
  )
}

const EvidenceArea = styled.section`
  display: flex;
  flex-direction: column;
  gap: ${space[7]};
  min-width: 0;
  padding: ${space[8]};
  border: 1px dashed ${color.lineStrong};
  border-radius: ${radius.card};
  background: ${color.surface};
  ${raisedOnField}
  /* Files dragged over the panel, outside any group, go to Ungrouped. */
  &[data-drop='over'] {
    border-color: ${color.accent};
    box-shadow: 0 0 0 ${ring.width} ${color.accentWeak};
  }
`
const EvidenceLabel = styled.h2`
  margin: 0;
  ${type.label}
  color: ${color.muted};
`
