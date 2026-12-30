import type { BatchAttentionDto, CaptureSnapshotDto } from '@invimport/contracts'
import { batchHref, type ProcessingStep } from '#/navigation/batch-route'
import type { ProcessingClient } from '#/processing/types'
import { ProcessingWorkspace } from './ProcessingWorkspace'
import type { SharperRequestStore } from './ExamineView'
import type { InstructionDelivery } from '#/processing/instruction-delivery'
import { useBatchCommands } from '#/context'
import type { DrawerRestoreStore } from '#/processing/drawer-restore'
import type { AnswerOutcomeStore } from '#/processing/answer-outcomes'
import type { SavedStatusStore } from '#/processing/saved-status'

interface Props {
  batch: CaptureSnapshotDto
  /** The batch a draft was made on, which its save names; `batch` can be newer. */
  draftBatch?: CaptureSnapshotDto
  client: ProcessingClient
  step: ProcessingStep
  questionId?: string
  sessionId?: string | null
  /** The job whose session page the route names. */
  sessionPageJobId?: string
  sessionPageAttemptId?: string
  /** A lot whose output the step opens in view, from the address. */
  focusLotId?: string | null
  /** The batch attention read the header counts from. */
  attention?: BatchAttentionDto
  /** The attention read failed, so Needs you cannot list everything the header counts. */
  attentionUnavailable?: boolean
  sharperRequests?: SharperRequestStore
  drawerRestore?: DrawerRestoreStore
  answerOutcomes?: AnswerOutcomeStore
  savedStatus?: SavedStatusStore
  onDirtyChange: (dirty: boolean) => void
  /** Retired lots keep their job history but cannot start new attempts. */
  retiredLotIds?: ReadonlySet<string>
  instructions?: {
    text: string | undefined
    unavailable?: boolean
    instruct?: (text: string, revision: string, key: string) => Promise<unknown>
    /** Whether the saved instructions reached the agents, kept across Processing's remounts. */
    delivery?: InstructionDelivery
    /** Sends the saved instructions to the agents again. */
    deliver?: () => Promise<void>
  }
  /** Drawn from restored snapshots before Capture's read lands; nothing can be changed. */
  displayOnly?: boolean
}

export function ProcessingStage({
  batch,
  draftBatch,
  client,
  step,
  questionId,
  sessionId,
  sessionPageJobId,
  sessionPageAttemptId,
  focusLotId,
  attention,
  attentionUnavailable,
  sharperRequests,
  drawerRestore,
  answerOutcomes,
  savedStatus,
  onDirtyChange,
  retiredLotIds,
  instructions,
  displayOnly,
}: Props) {
  const { edit, reload } = useBatchCommands()

  function navigateProcessing(view: ProcessingStep = 'overview', question?: string) {
    location.hash = batchHref(batch.id, { tab: 'processing', step: view, questionId: question })
  }

  return (
    <ProcessingWorkspace
      batch={batch}
      draftBatch={draftBatch}
      client={client}
      view={step}
      questionId={questionId}
      sessionId={sessionId}
      sessionPageJobId={sessionPageJobId}
      sessionPageAttemptId={sessionPageAttemptId}
      focusLotId={focusLotId}
      attention={attention}
      attentionUnavailable={attentionUnavailable}
      sharperRequests={sharperRequests}
      drawerRestore={drawerRestore}
      answerOutcomes={answerOutcomes}
      savedStatus={savedStatus}
      navigate={navigateProcessing}
      onDirtyChange={onDirtyChange}
      onSaved={reload}
      edit={edit}
      retiredLotIds={retiredLotIds}
      instructions={instructions}
      displayOnly={displayOnly}
    />
  )
}
