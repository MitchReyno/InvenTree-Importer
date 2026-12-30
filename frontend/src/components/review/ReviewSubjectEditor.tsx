import { useCallback, useRef } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { MediaEditDto } from '@invimport/contracts'
import type { Snapshot } from '#/capture/types'
import type { MediaClient } from '#/media/types'
import { useEvidenceWorkspace } from '#/media/useEvidenceWorkspace'
import { CaptureEditor } from '#/components/capture/CaptureEditor'
import { SubjectAttachmentChoice } from '#/components/media/SubjectAttachmentChoice'
import {
  DebugDetails,
  Heading,
  HeadingRow,
  HelpButton,
  Panel,
  ReadState,
  Skeleton,
  Small,
  Button,
} from '#/components/ui'
import { useApiClients, useBatchCommands } from '#/context'
import type { CaptureEdit } from '#/capture/types'

export const ADD_LOT = 'add_lot'
export const ADD_PART = 'add_part'

type Props = {
  batch: Snapshot
  subjectId: string
  /** Each surface is fenced separately, so one draft's save can never remount the other. */
  subjectDisabled: boolean
  attachmentDisabled: boolean
  dirty: boolean
  edit: CaptureEdit
  onDirtyChange: (dirty: boolean) => void
  onAttachmentDirtyChange: (dirty: boolean) => void
  onClose: () => void
  /** Keeps the subject in the URL while the editor is open; cleared while a save is in flight. */
  retainRoute: (retain: boolean) => void
}

/** Focused manual create/edit for one subject using the existing capture commands. */
export function ReviewSubjectEditor({
  batch,
  subjectId,
  subjectDisabled,
  attachmentDisabled,
  dirty,
  edit,
  onDirtyChange,
  onAttachmentDirtyChange,
  onClose,
  retainRoute,
}: Props) {
  const { reload } = useBatchCommands()
  const { media } = useApiClients()
  const lot = batch.lots.find((item) => item.id === subjectId)
  const part = batch.parts.find((item) => item.id === subjectId)
  let title = 'Add a physical lot'
  if (lot) {
    title = `Lot: ${lot.label}`
  } else if (part) {
    title = `Shared Part: ${part.label}`
  } else if (subjectId === ADD_PART) {
    title = 'Add a shared Part proposal'
  }

  // A successful save remounts Review at the new revision, which must not reopen this editor.
  const save = useCallback<CaptureEdit>(
    async (...command) => {
      retainRoute(false)
      const saved = await edit(...command)
      if (saved === false) {
        retainRoute(true)
      } else {
        onDirtyChange(false)
        onClose()
      }
      return saved
    },
    [edit, onClose, onDirtyChange, retainRoute],
  )

  return (
    <EditorPanel role="region" aria-labelledby="subject-editor-title">
      <HeadingRow>
        <Heading id="subject-editor-title">{title}</Heading>
        <Button type="button" disabled={dirty} onClick={onClose}>
          Close editor{dirty ? ' · save or discard first' : ''}
        </Button>
      </HeadingRow>
      {part && (
        <Affects>
          <Small>
            Affects {batch.lots.filter((item) => item.part_subject_id === part.id).length} lots.
          </Small>
          <HelpButton
            label="About shared Parts"
            explanation="Lots that share a Part keep their own quantities and stay separate lots."
          />
        </Affects>
      )}
      <DebugDetails label="Saved values">
        <p>Saved values are human choices, not inferred or approved inventory effects.</p>
      </DebugDetails>
      <CaptureEditor
        key={subjectId}
        batch={batch}
        selected={subjectId}
        frozen={subjectDisabled}
        dirty={dirty}
        onDirty={onDirtyChange}
        edit={save}
      />
      {media && (lot || part) && (
        <ReviewAttachment
          batch={batch}
          subjectId={subjectId}
          client={media}
          disabled={attachmentDisabled}
          onDirtyChange={onAttachmentDirtyChange}
          reload={reload}
        />
      )}
    </EditorPanel>
  )
}

function ReviewAttachment({
  batch,
  subjectId,
  client,
  disabled,
  onDirtyChange,
  reload,
}: {
  batch: Snapshot
  subjectId: string
  client: MediaClient
  disabled: boolean
  onDirtyChange: (dirty: boolean) => void
  reload: () => Promise<void>
}) {
  // The attachment stays dirty from dispatch until the host reload after acknowledgement, so a
  // sibling draft cannot start in the gap and then be remounted by that reload.
  const workspaceDirty = useRef(false)
  const reconciling = useRef(false)
  const report = useCallback(() => {
    onDirtyChange(workspaceDirty.current || reconciling.current)
  }, [onDirtyChange])
  const reportWorkspace = useCallback(
    (dirty: boolean) => {
      workspaceDirty.current = dirty
      report()
    },
    [report],
  )
  const state = useEvidenceWorkspace(batch.id, client, disabled, reportWorkspace)
  const { command } = state

  async function reconcile(send: () => Promise<boolean>) {
    reconciling.current = true
    report()
    try {
      if (await send()) {
        await reload()
      }
    } finally {
      reconciling.current = false
      report()
    }
  }

  const choose = (change: MediaEditDto['change']) => reconcile(() => state.edit(change))

  const retry = () =>
    reconcile(async () => {
      await state.retry()
      return !command.hasPendingIntent()
    })

  if (!state.snapshot) {
    return (
      <ReadState phase="empty" skeleton={<Skeleton width="100%" height={space[12]} />}>
        {null}
      </ReadState>
    )
  }
  return (
    <>
      <SubjectAttachmentChoice
        batch={batch}
        subjectId={subjectId}
        snapshot={state.snapshot}
        disabled={disabled || command.busy || command.pending || state.unavailable}
        edit={choose}
      />
      {state.error && <Small role="alert">{state.error}</Small>}
      {command.message && <Small role="alert">{command.message}</Small>}
      {command.pending && (
        <Actions>
          <Button type="button" disabled={command.busy || disabled} onClick={() => void retry()}>
            Retry exact attachment change
          </Button>
          <Button type="button" disabled={command.busy} onClick={state.discard}>
            Discard unconfirmed attachment change
          </Button>
        </Actions>
      )}
    </>
  )
}

const Affects = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
`
const EditorPanel = styled(Panel)`
  display: grid;
  gap: ${space[5]};
`
