import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const SRC = join(__dirname, '..')

/** What held an edit before this folder's store. A form uses these or the store, never both. */
const OLD_WAYS = [
  'useDirtySources',
  'useDraft',
  'useFieldDraft',
  'useFieldEdit',
  'useInputReport',
  'useKeptForm',
  'useRegionChoice',
  'useReplan',
  'useReportDirty',
  'useSaveQueue',
  'useUnsaved',
]

/** The files that still use them. Only ever take one out: a new form holds its edits in the store. */
const STILL = new Set([
  'capture/replan.ts',
  'capture/useFieldEdit.ts',
  'capture/useSaveQueue.ts',
  'components/capture/BatchSettingsPanel.tsx',
  'components/capture/CaptureEditor.tsx',
  'components/media/MediaCropDialog.tsx',
  'components/media/PageRangeForm.tsx',
  'components/operator/BulkEditPanel.tsx',
  'components/operator/CompareMatches.tsx',
  'components/operator/DecisionPanel.tsx',
  'components/operator/DismissWarning.tsx',
  'components/operator/ExcludeLot.tsx',
  'components/operator/FlagLine.tsx',
  'components/operator/InstructionForm.tsx',
  'components/operator/LotFlags.tsx',
  'components/operator/ObservationMove.tsx',
  'components/operator/QuickLotEdit.tsx',
  'components/operator/RestructureDialog.tsx',
  'components/operator/TableWorkspace.tsx',
  'components/processing/ExamineView.tsx',
  'components/processing/InstructionField.tsx',
  'components/processing/ProcessingWorkspace.tsx',
  'components/processing/ReadingEdit.tsx',
  'components/processing/images/ImagesProposalSection.tsx',
  'components/processing/images/ImagesReview.tsx',
  'components/review/ManualWorkspace.tsx',
  'components/review/RegionStage.tsx',
  'components/review/ReviewMap.tsx',
  'components/review/ReviewMapStage.tsx',
  'components/review/ReviewWorkspace.tsx',
  'components/review/TellExamine.tsx',
  'components/review/records/AskControl.tsx',
  'components/review/records/BoughtAs.tsx',
  'components/review/records/BoughtAsEditor.tsx',
  'components/review/records/CatalogueDraftEditor.tsx',
  'components/review/records/CompanyEditor.tsx',
  'components/review/records/CompanyPartEditor.tsx',
  'components/review/records/DatasheetFetch.tsx',
  'components/review/records/ExistingPartChanges.tsx',
  'components/review/records/ExistingPartFills.tsx',
  'components/review/records/FieldQuestion.tsx',
  'components/review/records/KeptForm.tsx',
  'components/review/records/LotPartChanges.tsx',
  'components/review/records/ParameterChangeEditor.tsx',
  'components/review/records/ParameterEditor.tsx',
  'components/review/records/ParameterFillEditor.tsx',
  'components/review/records/PartDecision.tsx',
  'components/review/records/PartEditor.tsx',
  'components/review/records/ProposedCompanyEditor.tsx',
  'components/review/records/RecordsStage.tsx',
  'components/review/records/SourcingEditor.tsx',
  'components/review/records/StockDetailsEditor.tsx',
  'components/review/records/TemplateEditor.tsx',
  'components/review/records/draft.tsx',
  'components/review/records/useIdentityAnswer.tsx',
  'components/review/records/useKeptForm.ts',
  'components/review/records/useUnsaved.ts',
  'components/settings/ApiTokenRow.tsx',
  'components/ui/EvidenceGroup.tsx',
  'media/useEvidenceWorkspace.ts',
  'navigation/useReportDirty.ts',
  'operator/useDirtySources.ts',
  'operator/useRegionChoice.ts',
])

const used = new RegExp(`\\b(?:${OLD_WAYS.join('|')})\\b`)

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .filter((file) => used.test(readFileSync(join(SRC, file), 'utf8')))

test('no other file holds an edit in an old way', () => {
  expect(files.filter((file) => !STILL.has(file))).toEqual([])
})

test('a file that stopped leaves the list', () => {
  expect([...STILL].filter((file) => !files.includes(file))).toEqual([])
})
