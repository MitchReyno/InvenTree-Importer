import { createContext, useContext, type ReactNode } from 'react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureEdit, CaptureObserve, FieldAnswerCommand } from '#/capture/types'

/** The batch's review can't be read, so nothing typed from it can be saved yet. */
export interface ReviewReadFailure {
  reading: boolean
  retry: () => void
}

/** The open batch's capture commands, owned by `Batch`. */
export interface BatchCommands {
  edit: CaptureEdit
  /** Answers a quantity or stock-field question; resolves false when it was not saved. */
  answerField: FieldAnswerCommand
  /** Whether a save was sent whose answer was lost, so it may have been applied. */
  unconfirmed: () => boolean
  observe: CaptureObserve
  /** Why the latest command was not saved, for a dialog that covers the page's own message. */
  problem: string
  reviewUnread: ReviewReadFailure | null
  /** Reads the batch as it is now, without showing it. */
  read: () => Promise<CaptureSnapshotDto>
  /** Reloads the saved batch for the open stage. */
  reload: () => Promise<void>
}

const BatchCommandsContext = createContext<BatchCommands | null>(null)

export function BatchCommandsProvider({
  value,
  children,
}: {
  value: BatchCommands
  children: ReactNode
}) {
  return <BatchCommandsContext.Provider value={value}>{children}</BatchCommandsContext.Provider>
}

/** The open batch's commands; only components rendered inside a batch may call it. */
export function useBatchCommands() {
  const commands = useContext(BatchCommandsContext)
  if (!commands) {
    throw new Error('useBatchCommands needs a BatchCommandsProvider')
  }

  return commands
}
