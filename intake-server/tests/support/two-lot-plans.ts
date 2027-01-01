import {
  existingPartChangeKey,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import type { GapsFill, PartImageBinding } from '#/execution/effects/stage-effects-scope.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { Planned } from '#/review/same-change.ts'
import { DRAFTS } from './catalogue-plan.ts'
import { evidence, EXISTING_PART, id, SOURCE } from './effects-run-plan.ts'
import {
  changesPlanInput,
  manufacturerPartAddition,
  parameterChange,
  suppliedBy,
} from './existing-part-changes.ts'
import { BOOK, ON, PAGES } from './manufacturer-datasheets.ts'

/** Two lots of the same Part, which InvenTree already has. */
export const [LOT_A, LOT_B] = [id(103), id(104)]
export const PART_SUBJECT = id(405)

export const IMAGE = evidence(501, 'image/png')
export const OTHER_IMAGE = evidence(504, 'image/png')
export const SHEET = evidence(505, 'application/pdf')
export const OTHER_SHEET = evidence(506, 'application/pdf')

const TARGET = { partSubjectId: PART_SUBJECT, part: EXISTING_PART } as const

export const valueFill = (value = '5 V'): GapsFill => ({
  ...TARGET,
  kind: 'parameter',
  template: '202',
  value,
  expected: { row: null },
})

export const sheetFill = (version: MediaPlanEvidence = SHEET): GapsFill => ({
  ...TARGET,
  kind: 'datasheet',
  artifactKey: id(303),
  version,
  expected: { datasheet: null },
})

export const imageOf = (version: MediaPlanEvidence = IMAGE): PartImageBinding => ({
  ...TARGET,
  partOperationKey: null,
  version,
  expected: { image: null },
})

const line = (n: number) => ({
  operationKey: id(100 + n),
  contributionKey: id(200 + n),
  part: EXISTING_PART,
  partOperationKey: null,
  location: null,
  locationOperationKey: null,
  quantity: '2.5',
  barcode: contributionBarcode(SOURCE, id(200 + n)),
})

/** A plan of these changes to the two lots' Part, before anything is sent. */
export function twoLotPlan(
  changes: readonly ExistingPartChange[] = [],
  fields: Partial<StageEffectsPlanInput> = {},
): Planned {
  const input = changesPlanInput(changes, {
    operations: [line(3), line(4)],
    evidence: [IMAGE, OTHER_IMAGE, SHEET, OTHER_SHEET, BOOK, PAGES],
    ...fields,
  })
  return {
    plan: buildRealServerPlan(input, 'owned-fake-effects/5').plan,
    states: [],
    made: new Map(),
  }
}

export const NEW_MAKER = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })

/** Every kind of step a round has for a Part InvenTree already has. */
export const everyPartStep = () =>
  twoLotPlan([parameterChange(), NEW_MAKER, suppliedBy(NEW_MAKER)], {
    gapsFills: [sheetFill(), valueFill()],
    partImages: [imageOf()],
    manufacturerDatasheets: [
      {
        ...TARGET,
        manufacturerPart: { operationKey: existingPartChangeKey(NEW_MAKER) },
        document: 'datasheet',
        version: SHEET,
      },
    ],
  })

/** Pages and their whole document, for a manufacturer part the two lots' Part has. */
export const heldSheets = () =>
  twoLotPlan([], {
    manufacturerDatasheets: [
      { ...ON.held, ...TARGET, document: 'datasheet', version: PAGES },
      { ...ON.held, ...TARGET, document: 'full_document', version: BOOK },
    ],
  })
