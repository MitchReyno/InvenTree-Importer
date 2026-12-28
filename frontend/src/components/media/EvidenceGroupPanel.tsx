import { GroupLocationControl } from './GroupLocationControl'
import { useCallback, useState, type ReactNode } from 'react'
import type {
  CaptureSnapshotDto,
  MediaSnapshotDto,
  MediaVersionDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import { mediaDisplayLabels, type MediaIdentityLabels } from '#/media/identity-labels'
import { reviewMap } from '#/operator/review-map'
import { predecessorLotIds } from '#/operator/review-model'
import type { EditMedia } from '#/media/types'
import type { UploadItem, UploadProgress, UploadQueue } from '#/media/useUploadQueue'
import {
  ActionsMenu,
  Paragraph,
  Button,
  EvidenceGroup,
  Dialog,
  EvidenceGrid,
} from '#/components/ui'
import { useEvidenceDropZone } from './EvidenceDropZone'
import { useFileDrop } from './useFileDrop'
import { EvidenceDragHandle } from './EvidenceDragHandle'
import { MediaEvidenceCard } from './MediaEvidenceCard'
import { EvidenceFileTile, fileTileShape } from './EvidenceFileTile'
import { UploadTile } from './UploadTile'
import { MediaEvidenceRelations } from './MediaEvidenceRelations'
import { MediaTextEditor } from './MediaTextEditor'
import { MediaNoteSummary } from './MediaNoteSummary'
import { InstructionForm } from '#/components/operator/InstructionForm'
import { useApiClients } from '#/context'
import type { CaptureEdit } from '#/capture/types'

type Props = {
  /** A file the address names; its viewer opens on arrival when it is in this group. */
  initialOpenId?: string
  /** The version of that file the address names, which its viewer opens at. */
  linkedVersionId?: string
  batch: CaptureSnapshotDto
  snapshot: MediaSnapshotDto
  groupId: string | null
  labels: MediaIdentityLabels
  frozen: boolean
  pending: boolean
  /** Retry and discard for an unconfirmed request, shown in the viewer that made it. */
  retained: ReactNode
  /** Why the last request failed; the page behind the viewer is inert. */
  notice: string | null
  selected: string[]
  edit: EditMedia
  blocked: (owner: string) => boolean
  dirty: (owner: string) => (value: boolean) => void
  select: (ids: string[]) => void
  choose: (kind: 'photos' | 'document', groupId?: string) => void
  /** Files dragged in from outside the page and dropped on this group. */
  dropFiles: (files: File[]) => void
  /** Whether dropped files would start uploading, which the highlight shows. */
  dropAccepting: boolean
  /** Picked files bound for this group, shown as tiles after its evidence. */
  uploads?: UploadItem[]
  /** Shown in the header as "Uploading 2 of 3". */
  uploadProgress?: UploadProgress | null
  uploadQueue?: Pick<UploadQueue, 'retry' | 'resume' | 'readAgain' | 'dismiss'>
  /** Retry and Read again wait while media commands are frozen. */
  uploadActionsDisabled?: boolean
  crop: (version: MediaVersionDto, page: number) => void
  review?: OperatorReviewDto
  reload?: () => Promise<void>
  /** Capture command for the group's location assignment; absent where capture is read-only. */
  captureEdit?: CaptureEdit
  /** The region's element id, which takes focus once a file in it is deleted. */
  regionId?: string
  /** Why a file can't be deleted now, or null when its Delete can be chosen. */
  deleteRefusal?: (item: MediaSnapshotDto['evidence'][number]) => string | null
  onDelete?: (item: MediaSnapshotDto['evidence'][number]) => void
  /** Why a file can't be moved now, or null when its Move to group can be chosen. */
  moveRefusal?: (item: MediaSnapshotDto['evidence'][number]) => string | null
  /** Selects the file and hands focus to the selection's move control. */
  onMoveToGroup?: (item: MediaSnapshotDto['evidence'][number]) => void
  /** A media request is being sent: Move to group… and Delete… wait, with no reason to give. */
  sending?: boolean
  /** Receives each file's actions button, so focus can return to a restored file. */
  actionsRef?: (evidenceId: string, element: HTMLButtonElement | null) => void
}

const extractKey = (evidenceId: string) => `extract:${evidenceId}`

export function EvidenceGroupPanel({
  initialOpenId,
  linkedVersionId,
  batch,
  snapshot,
  groupId,
  labels,
  frozen,
  pending,
  retained,
  notice,
  selected,
  edit,
  blocked,
  dirty,
  select,
  choose,
  dropFiles,
  dropAccepting,
  uploads = [],
  uploadProgress,
  uploadQueue,
  uploadActionsDisabled = true,
  crop,
  review,
  reload,
  captureEdit,
  regionId,
  deleteRefusal,
  onDelete,
  moveRefusal,
  onMoveToGroup,
  sending = false,
  actionsRef,
}: Props) {
  const { operator } = useApiClients()
  const [noteId, setNoteId] = useState<string | null>(null)

  const namedHere = (photoId: string | undefined) => {
    const named = snapshot.evidence.find((item) => item.id === photoId)
    return named && named.group_id === groupId ? named.id : null
  }

  const [openId, setOpenId] = useState<string | null>(() => namedHere(initialOpenId))
  // A link to another photo while Capture stays mounted opens it, unless a note draft is open.
  const link = `${initialOpenId}/${linkedVersionId}`
  const [openedLink, setOpenedLink] = useState(link)
  // Marked only for the visit the link made; opening the file again from its tile marks nothing.
  const [linkVisited, setLinkVisited] = useState(false)
  // Closing the viewer would unmount the note editor and lose its draft.
  const [noteDirty, setNoteDirty] = useState(false)
  const [rangeDirty, setRangeDirty] = useState(false)
  // Stable per file, as the form tells a replaced callback its state again.
  const extractSource = openId ? extractKey(openId) : null
  const reportRange = useCallback(
    (value: boolean) => {
      setRangeDirty(value)
      if (extractSource) {
        dirty(extractSource)(value)
      }
    },
    [dirty, extractSource],
  )
  if (openedLink !== link && !noteDirty) {
    setOpenedLink(link)
    setLinkVisited(false)
    setOpenId(namedHere(initialOpenId))
  }
  const [instructions, setInstructions] = useState(false)
  const group = snapshot.groups.find((item) => item.id === groupId)
  const name = group?.label ?? 'Ungrouped'
  const evidence = snapshot.evidence.filter((item) => item.group_id === groupId)
  const opened = evidence.find((item) => item.id === openId)
  const renameKey = `rename:${groupId}`

  // The Map's own count: links to a lot, its Part or an earlier lot, and observed regions.
  const map = reviewMap(
    batch,
    snapshot.evidence,
    new Set(batch.lots.filter((lot) => lot.retired).map((lot) => lot.id)),
    predecessorLotIds(review),
  )
  const lotsOf = new Map(map.files.map((file) => [file.id, file.lotIds]))
  const groupLots = new Set(evidence.flatMap((item) => lotsOf.get(item.id) ?? []))
  // Without the review's lineage, links to a split or merged lot's predecessors can't be followed,
  // so counts are withheld rather than shown as zero, as the Map holds its conclusions.
  const lineageKnown = review !== undefined || !batch.lots.some((lot) => lot.retired)

  function supportedLots(item: MediaSnapshotDto['evidence'][number]) {
    if (!lineageKnown) {
      return undefined
    }
    const count = lotsOf.get(item.id)?.length ?? 0
    return count === 1 ? '1 lot' : `${count} lots`
  }

  // Files sharing a name are numbered; their identifiers stay in the viewer's details.
  const displayLabels = mediaDisplayLabels(snapshot.evidence, snapshot.removed)

  function fileName(item: MediaSnapshotDto['evidence'][number]) {
    return displayLabels.evidence.get(item.id) ?? item.label
  }

  const instructionKey = `instructions:${groupId}`
  const locationKey = `location:${groupId}`

  function closeViewer() {
    setNoteId(null)
    setOpenId(null)
    setLinkVisited(true)
  }

  const label = `${name} · ${evidence.length} files`
  const lotCount = groupLots.size === 1 ? '1 lot' : `${groupLots.size} lots`
  const uploadingText =
    uploadProgress && `Uploading ${uploadProgress.current} of ${uploadProgress.total}`
  const metaParts = [lineageKnown ? lotCount : null, uploadingText].filter(Boolean)
  const meta = metaParts.length ? metaParts.join(' · ') : undefined
  const drop = useEvidenceDropZone(groupId, label, frozen)
  const fileDrop = useFileDrop(dropFiles, () => dropAccepting)
  const dropState = drop.dropState === 'over' || fileDrop.over ? 'over' : 'none'

  return (
    <EvidenceGroup
      ref={drop.ref}
      id={regionId}
      dropState={dropState}
      fileDrop={fileDrop.handlers}
      name={name}
      count={evidence.length}
      meta={meta}
      ungrouped={!group}
      label={label}
      tabIndex={-1}
      nameLabel={`Name for ${name}`}
      nameDisabled={blocked(renameKey)}
      onDraftChange={dirty(renameKey)}
      onRename={
        group
          ? (label) =>
              void edit({ kind: 'rename_group', group_id: group.id, label }, snapshot.revision)
          : undefined
      }
      actions={
        group && (
          <>
            <Button
              size="sm"
              icon="＋"
              aria-label={`Add photos to ${name}`}
              disabled={blocked('upload')}
              onClick={() => choose('photos', group.id)}
            >
              Add photos
            </Button>
            <Button
              size="sm"
              icon="＋"
              aria-label={`Add document to ${name}`}
              disabled={blocked('upload')}
              onClick={() => choose('document', group.id)}
            >
              Add document
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Ungroup ${name}`}
              disabled={blocked('selection')}
              onClick={() => void edit({ kind: 'ungroup', group_id: group.id })}
            >
              Ungroup
            </Button>
            {operator && review && reload && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Edit note for group ${name}`}
                disabled={blocked(instructionKey)}
                onClick={() => setInstructions(true)}
              >
                Edit note
              </Button>
            )}
          </>
        )
      }
    >
      {group && (
        <>
          <MediaNoteSummary title="Group note" note={group.note} />
          {operator && review && reload && instructions && (
            <InstructionForm
              batch={batch}
              review={review}
              client={operator}
              groupId={group.id}
              label={`Group “${name}”`}
              disabled={blocked(instructionKey)}
              reload={reload}
              onDirtyChange={dirty(instructionKey)}
            />
          )}
          {captureEdit && (
            <GroupLocationControl
              batch={batch}
              groupId={group.id}
              name={name}
              disabled={frozen || blocked(locationKey)}
              edit={captureEdit}
              reload={reload}
              onDirtyChange={dirty(locationKey)}
            />
          )}
        </>
      )}
      {!evidence.length && !uploads.length && <Paragraph>No files in this group.</Paragraph>}
      <EvidenceGrid>
        {evidence.map((item) => {
          const controlLabel = fileName(item)
          return (
            <EvidenceDragHandle
              key={item.id}
              evidenceId={item.id}
              label={controlLabel}
              disabled={blocked('selection')}
              ratio={fileTileShape(item).ratio}
            >
              {(handle) => (
                <EvidenceFileTile
                  batchId={batch.id}
                  evidence={item}
                  name={controlLabel}
                  support={supportedLots(item)}
                  handle={handle}
                  selectable={!blocked('selection')}
                  selected={selected.includes(item.id)}
                  onSelect={(checked) =>
                    select(
                      checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
                    )
                  }
                  onOpen={() => setOpenId(item.id)}
                  actions={
                    onDelete && deleteRefusal ? (
                      <ActionsMenu
                        label={`Actions for ${controlLabel}`}
                        triggerRef={(element) => actionsRef?.(item.id, element)}
                        items={[
                          { label: 'Open', onSelect: () => setOpenId(item.id) },
                          {
                            label: 'Move to group…',
                            onSelect: () => onMoveToGroup?.(item),
                            disabledReason:
                              (onMoveToGroup
                                ? moveRefusal?.(item)
                                : 'Moving isn’t available here.') ?? undefined,
                            disabled: sending,
                          },
                          {
                            label: 'Delete…',
                            onSelect: () => onDelete(item),
                            disabledReason: deleteRefusal(item) ?? undefined,
                            disabled: sending,
                          },
                        ]}
                      />
                    ) : undefined
                  }
                  onNote={
                    blocked(`note:${item.id}`)
                      ? undefined
                      : () => {
                          setOpenId(item.id)
                          setNoteId(item.id)
                        }
                  }
                />
              )}
            </EvidenceDragHandle>
          )
        })}
        {uploadQueue &&
          uploads.map((item) => (
            <UploadTile
              key={item.id}
              item={item}
              disabled={uploadActionsDisabled}
              queue={uploadQueue}
            />
          ))}
      </EvidenceGrid>
      {opened && (
        <Dialog title={fileName(opened)} onClose={closeViewer} closeDisabled={noteDirty}>
          <MediaEvidenceCard
            labels={labels}
            names={displayLabels}
            linkedVersionId={
              opened.id === initialOpenId && !linkVisited ? linkedVersionId : undefined
            }
            batchId={batch.id}
            evidence={opened}
            disabled={blocked('crop')}
            onCrop={crop}
            extract={{
              derivations: snapshot.derivations.filter((item) => item.evidence_id === opened.id),
              disabled: blocked(extractKey(opened.id)),
              onDirtyChange: reportRange,
              onExtract: (version, range) =>
                edit(
                  {
                    kind: 'derive',
                    evidence_id: opened.id,
                    derivation_id: crypto.randomUUID(),
                    recipe: {
                      version: 'pdf-page-extract/1',
                      source_version_id: version.id,
                      source_digest: version.digest,
                      ...range,
                    },
                  },
                  snapshot.revision,
                ),
            }}
          />
          <MediaNoteSummary title="Evidence note" note={opened.note} />
          <Button disabled={blocked(`note:${opened.id}`)} onClick={() => setNoteId(opened.id)}>
            Edit note for {fileName(opened)}
          </Button>
          {noteId === opened.id && (
            <MediaTextEditor
              label={`Note for ${fileName(opened)}`}
              action="Save evidence note"
              text={opened.note?.text ?? ''}
              revision={snapshot.revision}
              maximum={8192}
              multiline
              disabled={blocked(`note:${opened.id}`)}
              pending={pending}
              onDirtyChange={(value) => {
                setNoteDirty(value)
                dirty(`note:${opened.id}`)(value)
              }}
              onCancel={() => setNoteId(null)}
              onSave={(text, revision) =>
                edit({ kind: 'evidence_note', evidence_id: opened.id, text }, revision, () => {
                  dirty(`note:${opened.id}`)(false)
                  setNoteId(null)
                  setNoteDirty(false)
                })
              }
            />
          )}
          {(noteDirty || rangeDirty) && notice && <Paragraph role="alert">{notice}</Paragraph>}
          {(noteDirty || rangeDirty) && pending && retained}
          <MediaEvidenceRelations
            batch={batch}
            evidence={opened}
            disabled={blocked('relations')}
            edit={edit}
          />
        </Dialog>
      )}
    </EvidenceGroup>
  )
}
