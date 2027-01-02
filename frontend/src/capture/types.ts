import type {
  InstructionEditDto,
  OperatorReviewDto,
  CaptureEditDto,
  CaptureSnapshotDto,
  CaptureObservationDto,
  InventoryModelDto,
  FieldAnswerDto,
} from '@invimport/contracts'

import type {
  CaptureBatchSettingsChangeDto,
  ManualWorkspaceDto,
  MediaReceiptDto,
} from '@invimport/contracts'
import type { FormChange } from '#/edits/kinds'
import type { CatalogueClient } from '#/catalogue/types'
import type { DirtyReport } from '#/navigation/unsaved-changes'

export type Snapshot = CaptureSnapshotDto
export type Quantity = Snapshot['lots'][number]['quantity']
export type Reference = Snapshot['lots'][number]['location']
/**
 * What an edit stands on besides the batch's revision, which the server checks: the identity
 * question it answers, or that it confirms a value the agents proposed.
 */
export type EditBasis = Pick<CaptureEditDto, 'field_basis' | 'confirms_proposed'>
/**
 * Plans an edit again on the batch as it is now, for a save refused only because the batch moved
 * on: an agent's publish does that. A problem when the batch no longer takes the edit. Only for an
 * edit whose own meaning the server checks, or one that changes nothing already there.
 */
export type Replan = (
  batch: CaptureSnapshotDto,
) => (Pick<CaptureEditDto, 'change'> & EditBasis) | { problem: string }
/**
 * Resolves false when the change was not saved; the host shows why. `Batch` resolves the accepted
 * snapshot, so a follow-up command can use what the save created.
 */
export type CaptureEdit<Change = FormChange> = (
  change: Change,
  /** The revision the change applies to, for a command that follows one just confirmed. */
  expectedRevision?: string,
  basis?: EditBasis,
  replan?: Replan,
  /** All the operator answered, when the change may hold only part of it, so a retry is known. */
  given?: string,
) => Promise<CaptureSnapshotDto | boolean | void>
export type CaptureEditOrUnknown = (
  ...edit: Parameters<CaptureEdit<CaptureEditDto['change']>>
) => Promise<Awaited<ReturnType<CaptureEdit>> | null>
export type FieldAnswerCommand = (
  answer: Omit<FieldAnswerDto, 'expected_capture_revision'>,
) => Promise<CaptureSnapshotDto | false>
export type CaptureObserve = (
  model: InventoryModelDto,
  pk: string,
  /** The target context a proposal named the record in; another current context refuses it. */
  targetContextId?: string,
  /** Whether the caller still wants the answer, so one it has moved past reports no failure. */
  isCurrent?: () => boolean,
) => Promise<CaptureObservationDto | null>
export type CaptureWorkspaceProps = {
  batch: Snapshot
  busy: boolean
  onDirtyChange?: DirtyReport
  operatorReview?: OperatorReviewDto
  settings?: SettingsPorts
  /** A photo the address names, whose viewer opens on arrival. */
  photoId?: string
  /** The version of it the viewer opens at. */
  versionId?: string
}

/** Custom instructions with the saved text they were typed over. */
export type InstructionText = Pick<InstructionEditDto, 'text' | 'base'>

/** Raw retained commands for the autosave owner; it supplies revisions and delivery keys. */
export type SettingsPorts = {
  connected: boolean
  save: (change: CaptureBatchSettingsChangeDto, revision: string, key: string) => Promise<Snapshot>
  /** Adopts an acknowledged or freshly read snapshot as edit authority without remounting. */
  accept: (snapshot: Snapshot) => void
  read: () => Promise<Snapshot>
  instruct?: (edit: InstructionText, revision: string, key: string) => Promise<OperatorReviewDto>
  /** Reads the saved instructions, which Keep my edits needs before it replaces them. */
  readReview?: () => Promise<OperatorReviewDto>
  /** The revision an upload is checked against, which isn't the batch's. */
  mediaRevision?: () => Promise<string>
  uploadLogo?: (
    file: Blob,
    label: string,
    mediaRevision: string,
    key: string,
  ) => Promise<MediaReceiptDto>
  catalogue?: CatalogueClient
  /** The batch's rounds, which say what became of its purchase order. */
  workspace?: () => Promise<ManualWorkspaceDto>
}
