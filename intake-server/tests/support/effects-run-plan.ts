import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import { supportedCreateBody } from '#/execution/effects/effects-body.service.ts'
import type { AnswerFacts } from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  companyCreateKey,
  locationCreateKey,
  logicalEffectKey,
  partSpecDigest,
  recordSpecDigest,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import { linkEffectKey, stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import {
  buildRealServerPlan,
  gapsFillKey,
  partImageKey,
  type GapsFill,
  type PartImageBinding,
} from '#/execution/effects/stage-effects-plan.ts'
import {
  partDestinationKey,
  partTransferKey,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { RUN, type SentWrite } from './fake-supported-journal.ts'

export const SOURCE = '00000000-0000-4000-8000-000000000031'
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const SCOPE = {
  deploymentId: id(1),
  targetId: id(2),
  contextId: id(3),
  epoch: id(4),
  continuity: 'continuity',
  sourceId: id(5),
  originalSourceKey: SOURCE,
  mediaConfigured: true,
  mediaInputsDigest: 'e'.repeat(64),
}

/** The Part the run's stock already belongs to, and the one an earlier run of its source made. */
export const EXISTING_PART = '144'
export const REUSED_PART = '155'

/** The file of evidence `n`; a store that serves it serves the approved bytes. */
export const fileBytes = (n: number) => Buffer.from(`evidence file ${n}`)

export function evidence(n: number, mediaType: MediaPlanEvidence['mediaType']): MediaPlanEvidence {
  const digest = sha256(fileBytes(n)).toString('hex')
  return {
    versionId: id(n),
    evidenceId: id(n + 50),
    blobDigest: digest,
    byteSize: String(fileBytes(n).length),
    mediaType,
    kind: 'original',
    originalVersionId: id(n),
    originalDigest: digest,
    recipeDigest: null,
  }
}

export function part(subjectId: string, name: string, prior: PartBinding['prior']): PartBinding {
  const reference = <M extends string>(model: M, pk: string) => ({
    observation_id: id(Number(pk)),
    target_context_id: id(3),
    model,
    pk,
  })
  const spec: PartBinding['spec'] = {
    name,
    category: reference('category', '81'),
    parameters: [
      {
        template: reference('parameter_template', '11'),
        category_mapping: reference('category_parameter', '31'),
        value: '10k',
      },
    ],
    manufacturer: { company: reference('company', '71'), mpn: 'MPN-1' },
    supplier: { company: reference('company', '72'), sku: 'SKU-1' },
    tags: [],
  }
  return { subjectId, spec, specDigest: partSpecDigest(spec), prior }
}

/**
 * One real plan holding every effect kind, on each sort of Part a plan can name: one the run
 * creates, one an earlier run created, and one already in InvenTree. `keys` names each effect.
 */
export function everyEffectPlan() {
  const created = part(id(401), 'New Part', null)
  const reused = part(id(402), 'Reused Part', {
    runId: id(403),
    intentId: id(404),
    pk: REUSED_PART,
  })
  const createPart = logicalEffectKey(created.subjectId, 'create_part')
  const image = evidence(501, 'image/png')
  const datasheet = evidence(502, 'application/pdf')

  const line = (n: number, onPart: string | null) => ({
    operationKey: id(100 + n),
    contributionKey: id(200 + n),
    part: onPart,
    partOperationKey: onPart === null ? createPart : null,
    location: null,
    locationOperationKey: n === 1 ? locationCreateKey(id(601)) : null,
    quantity: '2.5',
    barcode: contributionBarcode(SOURCE, id(200 + n)),
  })

  const transfer = (binding: PartBinding, artifact: number): PartTransfer => ({
    artifactKey: id(artifact),
    partSubjectId: binding.subjectId,
    destinationKey: partDestinationKey(binding.subjectId, null, binding),
    part: binding.prior?.pk ?? null,
    partOperationKey: binding.prior ? null : createPart,
    version: image,
    comment: null,
    prior: null,
  })

  const partImage = (subject: string, onPart: string | null): PartImageBinding => ({
    partSubjectId: subject,
    part: onPart,
    partOperationKey: onPart === null ? createPart : null,
    version: image,
    expected: { image: null },
  })

  const createdTransfer = transfer(created, 301)
  const reusedTransfer = transfer(reused, 302)
  const createdImage = partImage(created.subjectId, null)
  const existingImage = partImage(id(405), EXISTING_PART)
  const datasheetFill: GapsFill = {
    kind: 'datasheet',
    partSubjectId: id(405),
    part: EXISTING_PART,
    artifactKey: id(303),
    version: datasheet,
    expected: { datasheet: null },
  }
  const parameterFill: GapsFill = {
    kind: 'parameter',
    partSubjectId: id(405),
    part: EXISTING_PART,
    template: '201',
    value: '4.7 kΩ',
    expected: { row: null },
  }
  const location = { name: 'Shelf C', description: 'Reels', parent: '12' }
  const company = { name: 'Acme Reels', description: '', isManufacturer: true, logo: null }

  const { plan } = buildRealServerPlan(
    {
      ...SCOPE,
      parts: [created, reused],
      partAttachments: [createdTransfer, reusedTransfer],
      locations: [
        { draftId: id(601), spec: location, specDigest: recordSpecDigest(location), prior: null },
      ],
      companies: [
        { draftId: id(602), spec: company, specDigest: recordSpecDigest(company), prior: null },
      ],
      operations: [line(1, null), line(2, REUSED_PART), line(3, EXISTING_PART)],
      evidence: [image, datasheet],
      attachments: [
        {
          ...image,
          artifactKey: id(304),
          stockOperationKey: id(101),
          destination: 'stock_attachment',
        },
      ],
      partImages: [createdImage, existingImage],
      gapsFills: [datasheetFill, parameterFill],
    },
    'owned-fake-effects/5',
  )
  return {
    plan,
    keys: {
      createPart,
      createLocation: locationCreateKey(id(601)),
      createCompany: companyCreateKey(id(602)),
      parameter: logicalEffectKey(created.subjectId, 'parameter', '11'),
      manufacturer: logicalEffectKey(created.subjectId, 'manufacturer'),
      supplier: logicalEffectKey(created.subjectId, 'supplier'),
      createdAttachment: partTransferKey(createdTransfer),
      reusedAttachment: partTransferKey(reusedTransfer),
      createdImage: partImageKey(createdImage),
      existingImage: partImageKey(existingImage),
      datasheetFill: gapsFillKey(datasheetFill),
      parameterFill: gapsFillKey(parameterFill),
      createdStock: id(101),
      reusedStock: id(102),
      existingStock: id(103),
      link: linkEffectKey(id(101)),
      stockAttachment: stockAttachmentKey(id(304)),
    },
  }
}

/** The PK InvenTree gives the Part `everyEffectPlan` creates. */
export const CREATED_PART = '900'

/**
 * That Part's create, confirmed. The reply repeats every field sent, as the fake's
 * `createPart` does (tests/fixtures/inventree-1.5.0-records.ts).
 */
export async function createdPartWrite({
  plan,
  keys,
}: ReturnType<typeof everyEffectPlan>): Promise<SentWrite> {
  const step = plan.effects.find((effect) => effect.operationKey === keys.createPart)!
  // A Part create's body comes from the plan alone, so this pool answers nothing.
  const body = (await supportedCreateBody(fakePool([]).pool, RUN, plan, step))!
  const reply = { status: 201, body: { pk: Number(CREATED_PART), ...body } }
  return { operationKey: keys.createPart, body, reply }
}

/** The PK of the empty parameter row `existingPartPlan` updates. */
export const EMPTY_PARAMETER = '5501'

/** A plan that only fills gaps on a Part already in InvenTree, so it reuses no earlier run. */
export function existingPartPlan() {
  const datasheet = evidence(502, 'application/pdf')
  const target = { partSubjectId: id(405), part: EXISTING_PART }
  const fills = {
    datasheet: {
      ...target,
      kind: 'datasheet',
      artifactKey: id(303),
      version: datasheet,
      expected: { datasheet: null },
    },
    newParameter: {
      ...target,
      kind: 'parameter',
      template: '201',
      value: '4.7 kΩ',
      expected: { row: null },
    },
    emptyParameter: {
      ...target,
      kind: 'parameter',
      template: '202',
      // A checkbox's word, which InvenTree 1.5.0 stores as `True`.
      value: 'Yes',
      expected: { row: EMPTY_PARAMETER, data: '' },
    },
  } satisfies Record<string, GapsFill>
  const { plan } = buildRealServerPlan(
    {
      ...SCOPE,
      parts: [],
      partAttachments: [],
      locations: [],
      companies: [],
      operations: [
        {
          operationKey: id(103),
          contributionKey: id(203),
          part: EXISTING_PART,
          partOperationKey: null,
          location: null,
          locationOperationKey: null,
          quantity: '2.5',
          barcode: contributionBarcode(SOURCE, id(203)),
        },
      ],
      evidence: [datasheet],
      attachments: [],
      partImages: [],
      gapsFills: Object.values(fills),
    },
    'owned-fake-effects/5',
  )

  const step = (fill: GapsFill) =>
    plan.effects.find((effect) => effect.operationKey === gapsFillKey(fill))!

  return {
    plan,
    datasheetBytes: fileBytes(502),
    fills,
    steps: {
      datasheet: step(fills.datasheet),
      newParameter: step(fills.newParameter),
      emptyParameter: step(fills.emptyParameter),
    },
  }
}

/** What the operator can answer for an effect sent long ago, with nothing read since. */
export function answerFacts(fields: Partial<AnswerFacts> = {}): AnswerFacts {
  return {
    sentAt: new Date('2020-01-01T00:00:00Z'),
    check: null,
    matchingStock: [],
    ruledOut: [],
    stockUnread: false,
    heldBefore: new Set(),
    ...fields,
  }
}

/** One effect as the journal derives it before anything is sent. */
export function supportedState(fields: Partial<SupportedState> = {}): SupportedState {
  return {
    operationKey: id(700),
    kind: 'create_part',
    certainty: 'none',
    remotePks: [],
    createIntentId: null,
    verification: null,
    rejected: false,
    refusedFields: [],
    conflict: null,
    conflictAt: null,
    keyOwner: null,
    attributionUnreadable: false,
    linkFacts: null,
    tagsFacts: null,
    orderFacts: null,
    dependencyUnconfirmed: false,
    recordDeleted: false,
    targetDeleted: false,
    ruledOutBy: null,
    foundDone: false,
    existingRecord: null,
    parentDeleted: false,
    movedToPart: null,
    answerFacts: null,
    ...fields,
  }
}
