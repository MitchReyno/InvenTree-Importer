import {
  datasheetAdvice,
  fetchedCopiesOf,
  foundDatasheet,
  largeVersionsOf,
  mediaKindsOf,
  partImageChoice,
  validParameterFillValue,
  WITHOUT_DATASHEET,
  type FoundDatasheet,
  type ResearchDatasheet,
} from '@invimport/contracts'
import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  DecidedTarget,
  ManualIssueDto,
  MediaSnapshotDto,
} from '@invimport/contracts'
import type { AttachmentOperation, MediaPlanEvidence } from '#/execution/media-plan.ts'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import {
  MAX_STOCK_ATTACHMENTS_PER_STOCK,
  type GapsFill,
  type PartImageBinding,
} from '#/execution/effects/stage-effects-plan.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { croppedVersion } from '#/media/selected-crop.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { requireBoundedClosure } from './media/media-material.service.ts'
import { confirmedFills } from '#/records/fills.service.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { evidenceVersion } from './media/media-plan.ts'
import { currentDatasheet, researchDatasheet } from '#/processing/research-datasheet.service.ts'
import { quotedLabel } from './issue.ts'
import { issue, type ManualMaterial } from './model.ts'
import type { DraftBinding } from '#/execution/effects/catalogue-plan.ts'
import type { ExistingPartChange } from '#/execution/effects/existing-part-changes.ts'
import type { ManufacturerDatasheet } from '#/execution/effects/manufacturer-datasheets.ts'
import { manufacturerDatasheetScope, newPartMakers } from './datasheet-placement.ts'
import type { ChangeFacts, ParameterFact } from './existing-part-choices.ts'
import {
  existingPartScope,
  namedParameters,
  parameterChoiceIssue,
  parameterStateIssues,
  templateNames,
  undoneIssue,
  undoneValue,
  type LotChanges,
} from './existing-part-scope.ts'
import type { ManualConfig } from './authority.service.ts'
import type { AskedRound } from './purchase-order/order-preparation.service.ts'
import { orderedFrom } from './purchase-order/order-request.ts'
import { NOTHING_MADE, type Made, type MadeByLot } from './earlier-rounds.service.ts'

/**
 * A fact pass 3 records about the target: shown present, shown absent, or unknown because no read
 * could establish it. Unknown is never read as absent: a plan that depends on it is blocked.
 */
export type FactState = 'present' | 'absent' | 'unknown'

/** The key parameters the target lacks, each with the empty row to fill if it has one. */
export type MissingParameters =
  { state: 'known'; missing: { template: string; row: string | null }[] } | { state: 'unknown' }

/**
 * What a lot's Match outcome and its pass 3 say the plan does with it: a new Part (a clear
 * verdict or a New Part decision), or stock for an existing Part, with what pass 3 read of that
 * Part. Recorded with the lot's validation, so approval rebuilds the same plan.
 */
export interface StageFacts {
  decision: 'new_part' | 'add_stock' | 'fill_gaps'
  /** What the outcome decided for the target, which approval checks again (`targetAgrees`). */
  decided: DecidedTarget
  target: {
    pk: string
    image: FactState
    datasheet: FactState
    parameters: MissingParameters
  } | null
  outcome_revision: string
  identity_revision: string
  /** What was read for the lot's confirmed changes to its Part; absent when it has none. */
  changes?: ChangeFacts
}

/** The `/3` effects a preparation adds for its lots, or the issues that block them. */
export interface StageScope {
  partImages: PartImageBinding[]
  gapsFills: GapsFill[]
  /** The changes to what existing Parts already hold; only a `/5` plan has any. */
  existingPartChanges: ExistingPartChange[]
  /** The lots' datasheets on their manufacturer parts; only a `/5` plan has any. */
  manufacturerDatasheets: ManufacturerDatasheet[]
  /** Each confirmed stock image as its own stock attachment, beside the lot's single selection. */
  attachments: AttachmentOperation[]
  /** The derived crops, their originals and the datasheet PDFs those effects name. */
  versions: MediaInputVersion[]
  issues: ManualIssueDto[]
}

export const EMPTY_STAGE_SCOPE: StageScope = {
  partImages: [],
  gapsFills: [],
  existingPartChanges: [],
  manufacturerDatasheets: [],
  attachments: [],
  versions: [],
  issues: [],
}

/** The stock attachment key of a confirmed stock image: one per lot and crop. */
export function stockImageKey(lotId: string, versionId: string) {
  return logicalEffectKey(lotId, 'stock_image', versionId)
}

/**
 * The PDF the operator selected as the Part attachment of the lot's Part subject: what confirms a
 * datasheet. None when the selection isn't a PDF.
 */
export function selectedDatasheet(material: ManualMaterial, partSubjectId: string) {
  const inputs = material.mediaInputs?.get(partSubjectId)
  const selection = inputs?.attachments.find(
    (item) =>
      item.subject_id === partSubjectId &&
      item.destination === 'part_attachment' &&
      item.mode === 'selected',
  )
  const version = inputs?.versions.find((item) => item.versionId === selection?.version_id)
  if (!selection || !version || version.mediaType !== 'application/pdf') {
    return undefined
  }
  const originalId = version.recipe?.source_version_id ?? version.versionId
  const document = inputs!.versions.find((item) => item.versionId === originalId)
  if (!document) {
    throw new Error('media_original_authority_missing')
  }
  // The whole PDF, which is the version itself unless pages were cut from it.
  return { artifactKey: selection.id, version, document }
}

/**
 * The Part subjects whose selected PDF becomes a fill lot's datasheet fill rather than an
 * ordinary Part attachment: preparation leaves them out of its Part attachment transfers.
 */
export function datasheetSubjects(
  snapshot: CaptureSnapshotDto,
  material: ManualMaterial,
  decisions: ReadonlyMap<string, StageFacts['decision']>,
) {
  const subjects = new Set<string>()
  for (const [lotId, decision] of decisions) {
    const partSubjectId = snapshot.lots.find((lot) => lot.id === lotId)?.part_subject_id
    if (decision === 'fill_gaps' && partSubjectId && selectedDatasheet(material, partSubjectId)) {
      subjects.add(partSubjectId)
    }
  }
  return subjects
}

/** The lots whose Part has a datasheet PDF chosen, which their manufacturer part may take too. */
export function datasheetLots(snapshot: CaptureSnapshotDto, material: ManualMaterial) {
  return new Set(
    snapshot.lots
      .filter((lot) => lot.part_subject_id && selectedDatasheet(material, lot.part_subject_id))
      .map(({ id }) => id),
  )
}

/** A key parameter value the operator confirmed for a fill lot. */
export interface ConfirmedParameter {
  template: string
  value: string
}

/**
 * Reads the operator's confirmed key-parameter values for the fill lots given, in the caller's
 * transaction: per lot, each template's latest confirmed value for its decided Part.
 */
export type ConfirmedFillReader = (
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
) => Promise<Map<string, ConfirmedParameter[]>>

/** No fills confirmed: the reader for a setup without the Records reader, such as tests. */
export const noConfirmedFills: ConfirmedFillReader = async () => new Map()

/** The Records slice's confirmed fills, as preparation plans them: each lot's parameter values. */
export function recordsConfirmedFills(binding: CaptureBinding): ConfirmedFillReader {
  return async (client, batchId, lotIds) => {
    const fills = await confirmedFills(client, binding, batchId, lotIds)
    return new Map(
      fills.map((fill) => [
        fill.lotId,
        fill.parameters.map((parameter) => ({
          template: parameter.templatePk,
          value: parameter.value,
        })),
      ]),
    )
  }
}

/** What a deployment and its caller give `stageScope` beyond the lots themselves. */
export interface StageOptions {
  confirmedFills?: ConfirmedFillReader
  /** Whether the deployment changes what existing Parts hold, as `/5` does. */
  changesExistingParts?: boolean
  /** Whether datasheets go on new Parts and manufacturer parts as such, as `/5` does. */
  placesDatasheets?: boolean
  /** The drafts the lots need, with any an earlier run made. */
  drafts?: readonly DraftBinding[]
  /** What earlier rounds of each lot made of its changes to an existing Part. */
  madeBefore?: (lotId: string) => MadeByLot
  /** What the batch asks of a purchase order. */
  order?: Pick<AskedRound, 'request' | 'numbers'>
}

function changesUnavailable(material: Pick<ManualMaterial, 'partChanges'>, why: string) {
  return [...material.partChanges.keys()].map((lotId) =>
    issue('existing_part_change_unavailable', `${why} Clear them in Records.`, lotId),
  )
}

interface PlannedImage {
  lotId: string
  partSubjectId: string
  part: string | null
  partOperationKey: string | null
  versions: [MediaInputVersion, MediaInputVersion]
}

/**
 * The `/3` Part images, stock attachments and datasheet fills of a preparation's lots. An
 * add-stock or fill lot needs a confirmed stock image, and a confirmed Part image only when its
 * Part has none and no other selected lot for that Part confirms one; a lot's stock attachments, its single selection included, stop at eight; each
 * target Part gets at most one image and one datasheet, so lots confirming different ones are
 * blocked until they agree. A deployment without `owned-fake-effects/3` refuses them all.
 */
export async function stageScope(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  material: ManualMaterial,
  parts: readonly PartBinding[],
  lots: ReadonlyMap<string, StageFacts>,
  stageCapable: boolean,
  {
    confirmedFills = noConfirmedFills,
    changesExistingParts = false,
    placesDatasheets = false,
    drafts = [],
    madeBefore = () => NOTHING_MADE,
    order,
  }: StageOptions = {},
): Promise<StageScope> {
  const newParts = placesDatasheets ? newPartMakers(material, parts) : []
  if (!lots.size) {
    // Only Match's validation reads what a change expects.
    const issues = changesUnavailable(
      material,
      'Changes to an existing Part need the Match step, which this batch doesn’t have.',
    )
    const placed = manufacturerDatasheetScope(newParts, (subject) =>
      selectedDatasheet(material, subject),
    )
    const all = [...issues, ...placed.issues]
    return all.length || placed.versions.length
      ? { ...EMPTY_STAGE_SCOPE, ...placed, issues: all }
      : EMPTY_STAGE_SCOPE
  }
  const issues: ManualIssueDto[] = []
  const batchId = snapshot.id
  const nameOf = templateNames(snapshot.observations)
  const media = config.mediaEnabled ? await mediaSnapshot(client, config, batchId) : undefined
  const selections = media ? await currentImageSelections(client, batchId) : []
  const nameDatasheet = datasheetNamer(client, snapshot, media)
  const images: PlannedImage[] = []
  const attachments: AttachmentOperation[] = []
  const versions: MediaInputVersion[] = []
  const datasheets: {
    lotId: string
    partSubjectId: string
    part: string
    pdf: MediaInputVersion
    document: MediaInputVersion
    artifactKey: string
  }[] = []
  const parameters: {
    lotId: string
    partSubjectId: string
    part: string
    template: string
    value: string
    row: string | null
  }[] = []
  const fills = await confirmedFills(
    client,
    snapshot.id,
    [...lots].filter(([, facts]) => facts.decision === 'fill_gaps').map(([lotId]) => lotId),
  )

  const effects = [...material.effects].sort((a, b) => (a.lot_id < b.lot_id ? -1 : 1))
  // A Part image is needed once per target Part: a lot confirming one covers every selected lot
  // adding stock to that Part, so the others can clear a competing choice.
  const imagedTargets = new Set<string>()
  for (const effect of effects) {
    const target = lots.get(effect.lot_id)?.target
    const selection = selections.find((item) => item.lotId === effect.lot_id)
    if (target && selection?.images.some((image) => image.role === 'part_image')) {
      imagedTargets.add(target.pk)
    }
  }
  for (const effect of effects) {
    const facts = lots.get(effect.lot_id)
    if (!facts) {
      continue
    }
    const lotId = effect.lot_id
    const partSubjectId = snapshot.lots.find((item) => item.id === lotId)?.part_subject_id ?? null
    const selection = selections.find((item) => item.lotId === lotId)
    const partImage = selection?.images.find((image) => image.role === 'part_image')
    const stockImages = selection?.images.filter((image) => image.role === 'stock_image') ?? []
    const existing = facts.decision !== 'new_part'

    let usable = true
    for (const image of [...(partImage ? [partImage] : []), ...stockImages]) {
      const resolved = croppedVersion(media!, image, lotId)
      if ('problem' in resolved) {
        usable = false
        issues.push(imageIssue(lotId, resolved))
      }
    }
    if (existing && !stockImages.length) {
      issues.push(
        issue(
          'stock_image_required',
          'Confirm a stock photo for this lot in Processing › Images: stock added to an existing Part needs one.',
          lotId,
        ),
      )
    }
    const partHasImage = existing && facts.target?.image === 'present'
    const targetImaged = facts.target !== null && imagedTargets.has(facts.target.pk)
    if (existing && facts.target?.image === 'unknown') {
      issues.push(factUnknown('part_image_unknown', 'whether the Part has an image', lotId))
    } else if (existing && !partHasImage && !partImage && !targetImaged) {
      issues.push(
        issue(
          'part_image_required',
          'The Part this lot adds stock to has no image. Confirm a Part photo for it in Processing › Images.',
          lotId,
        ),
      )
    }
    const legacy = material.mediaInputs
      ?.get(lotId)
      ?.attachments.find((item) => item.subject_id === lotId && item.mode === 'selected')
    // A crop also selected as the lot's attachment is that one attachment, not a second.
    const extraImages = stockImages.filter((image) => image.derivationId !== legacy?.version_id)
    if (extraImages.length + (legacy ? 1 : 0) > MAX_STOCK_ATTACHMENTS_PER_STOCK) {
      usable = false
      issues.push(
        issue(
          'stock_image_limit',
          `A lot takes at most ${MAX_STOCK_ATTACHMENTS_PER_STOCK} stock photos, its attachment included. Remove some in Processing › Images.`,
          lotId,
        ),
      )
    }
    if (!usable) {
      continue
    }
    for (const image of extraImages) {
      const resolved = croppedVersion(media!, image, lotId) as {
        versions: [MediaInputVersion, MediaInputVersion]
      }
      versions.push(...resolved.versions)
      const evidence = evidenceVersion(resolved.versions[0], resolved.versions)
      attachments.push({
        ...evidence,
        artifactKey: stockImageKey(lotId, evidence.versionId),
        stockOperationKey: lotId,
        destination: 'stock_attachment',
      })
    }
    // A Part image goes to the created Part, or to an existing one that has none.
    if (partImage && !partHasImage && partSubjectId) {
      const resolved = croppedVersion(media!, partImage, lotId) as {
        versions: [MediaInputVersion, MediaInputVersion]
      }
      const binding = parts.find((part) => part.subjectId === partSubjectId)
      if (existing && facts.target) {
        images.push({
          lotId,
          partSubjectId,
          part: facts.target.pk,
          partOperationKey: null,
          versions: resolved.versions,
        })
      } else if (!existing && binding && !binding.prior && effect.part_id === null) {
        images.push({
          lotId,
          partSubjectId,
          part: null,
          partOperationKey: 'part_operation_key' in effect ? effect.part_operation_key : null,
          versions: resolved.versions,
        })
      }
    }

    // Research's datasheet waits for the operator only until they choose the Part's attachment.
    const awaitedDatasheet = async (partId: string) => {
      const own = material.partAttachments?.has(partId)
        ? undefined
        : await researchDatasheet(client, lotId, facts)
      return own ? [datasheetFileRequired(lotId, await nameDatasheet(partId, lotId, own))] : []
    }

    const created = existing ? undefined : parts.find((part) => part.subjectId === partSubjectId)
    if (placesDatasheets && created?.prior === null) {
      issues.push(...(await awaitedDatasheet(created.subjectId)))
    }
    if (facts.decision === 'fill_gaps' && facts.target && partSubjectId) {
      const selected = selectedDatasheet(material, partSubjectId)
      const datasheet = facts.target.datasheet
      if (datasheet === 'unknown') {
        issues.push(factUnknown('datasheet_unknown', 'whether the Part has a datasheet', lotId))
      } else if (selected && datasheet === 'absent') {
        datasheets.push({
          lotId,
          partSubjectId,
          part: facts.target.pk,
          pdf: selected.version,
          document: selected.document,
          artifactKey: selected.artifactKey,
        })
      } else if (
        selected &&
        !madeBefore(lotId).datasheet(facts.target.pk, selected.version.digest)
      ) {
        issues.push(
          issue(
            'datasheet_present',
            'The Part already has a datasheet. Clear the PDF selected as its Part attachment.',
            lotId,
          ),
        )
      } else if (datasheet === 'absent') {
        issues.push(...(await awaitedDatasheet(partSubjectId)))
      }
      const known = facts.target.parameters
      if (known.state === 'unknown') {
        issues.push(
          factUnknown('fill_parameters_unknown', 'which key parameters the Part lacks', lotId),
        )
        continue
      }
      const staleTemplates: string[] = []
      const states: ParameterFact[] = []
      const gone: { name: string; made: Made }[] = []
      for (const confirmed of fills.get(lotId) ?? []) {
        if (!validParameterFillValue(confirmed.value)) {
          issues.push(
            issue(
              'invalid_parameter_fill',
              'Edit or clear the confirmed parameter value before preparation.',
              lotId,
            ),
          )
          continue
        }
        const missing = known.missing.find((item) => item.template === confirmed.template)
        const read = facts.changes?.parameters.find(
          (item) => item.template === confirmed.template,
        ) ?? { template: confirmed.template, state: 'unknown' as const }
        const made = madeBefore(lotId).parameter(
          facts.target.pk,
          confirmed.template,
          confirmed.value,
        )
        if (made && !missing && read.state === 'held') {
          continue
        }
        if (made && !missing && read.state === 'unknown') {
          states.push(read)
          continue
        }
        if (made && missing && !made.confirmedSince) {
          const name = undoneValue(confirmed.value, confirmed.template, nameOf)
          gone.push({ name, made })
          continue
        }
        if (missing) {
          if (changesExistingParts) {
            states.push(read)
          }
          parameters.push({
            lotId,
            partSubjectId,
            part: facts.target.pk,
            template: confirmed.template,
            value: confirmed.value,
            row: missing.row,
          })
        } else {
          staleTemplates.push(confirmed.template)
        }
      }
      issues.push(...parameterStateIssues(lotId, states, nameOf), ...undoneIssue(lotId, gone, true))
      if (staleTemplates.length) {
        issues.push(
          issue(
            'parameter_fill_no_longer_missing',
            `The target no longer lists ${namedParameters(staleTemplates, nameOf)} as missing. Clear the stale fill confirmation in Records before preparing stock.`,
            lotId,
          ),
        )
      }
    }
  }

  const partImages: PartImageBinding[] = []
  const byTarget = new Map<string, PlannedImage[]>()
  for (const image of images) {
    const target = image.part ?? image.partOperationKey ?? ''
    byTarget.set(target, [...(byTarget.get(target) ?? []), image])
  }
  for (const planned of byTarget.values()) {
    const chosen = partImageChoice(planned.map((image) => image.versions[0].versionId))
    if (chosen === 'conflict') {
      for (const image of planned) {
        issues.push(
          issue(
            'part_image_choice_required',
            'Lots for the same Part confirm different Part photos. Confirm the same one for each, or clear the others.',
            image.lotId,
          ),
        )
      }
      continue
    }
    const first = planned[0]
    versions.push(...first.versions)
    partImages.push({
      partSubjectId: first.partSubjectId,
      part: first.part,
      partOperationKey: first.partOperationKey,
      version: evidenceVersion(first.versions[0], first.versions),
      expected: { image: null },
    })
  }

  const gapsFills: GapsFill[] = []
  const byPart = new Map<string, typeof datasheets>()
  for (const datasheet of datasheets) {
    byPart.set(datasheet.part, [...(byPart.get(datasheet.part) ?? []), datasheet])
  }
  for (const planned of byPart.values()) {
    if (new Set(planned.map((item) => item.pdf.digest)).size > 1) {
      for (const item of planned) {
        issues.push(
          issue(
            'datasheet_choice_required',
            'Lots for the same Part confirm different datasheets. Keep one datasheet for the Part.',
            item.lotId,
          ),
        )
      }
      continue
    }
    const first = planned[0]
    versions.push(...new Set([first.pdf, first.document]))
    gapsFills.push({
      kind: 'datasheet',
      partSubjectId: first.partSubjectId,
      part: first.part,
      artifactKey: first.artifactKey,
      version: evidenceVersion(first.pdf, [first.pdf, first.document]),
      expected: { datasheet: null },
    })
  }

  const byField = new Map<string, typeof parameters>()
  for (const parameter of parameters) {
    const field = `${parameter.part}:${parameter.template}`
    byField.set(field, [...(byField.get(field) ?? []), parameter])
  }
  // Each lot's disagreeing templates, raised as one issue per lot so a blocked response stays
  // within its bound however many parameters disagree.
  const disagreements = new Map<string, string[]>()
  for (const planned of byField.values()) {
    if (new Set(planned.map((item) => item.value)).size > 1) {
      for (const item of planned) {
        disagreements.set(item.lotId, [...(disagreements.get(item.lotId) ?? []), item.template])
      }
      continue
    }
    const first = planned[0]
    gapsFills.push({
      kind: 'parameter',
      partSubjectId: first.partSubjectId,
      part: first.part,
      template: first.template,
      value: first.value,
      expected: first.row === null ? { row: null } : { row: first.row, data: '' },
    })
  }
  for (const [lotId, templates] of disagreements) {
    issues.push(parameterChoiceIssue(lotId, templates, nameOf))
  }
  let existingPartChanges: ExistingPartChange[] = []
  let makers = newParts
  if (changesExistingParts) {
    const changed = effects.flatMap(({ lot_id: lotId }): LotChanges[] => {
      const changes = material.partChanges.get(lotId)
      const partSubjectId = snapshot.lots.find((item) => item.id === lotId)?.part_subject_id
      return changes && partSubjectId
        ? [
            {
              lotId,
              partSubjectId,
              changes,
              facts: lots.get(lotId)?.changes,
              made: madeBefore(lotId),
              ...(order ? { orderedFrom: orderedFrom(order, lotId) } : {}),
            },
          ]
        : []
    })
    const scope = existingPartScope(changed, parameters, drafts, nameOf)
    existingPartChanges = scope.changes
    makers = [...makers, ...(placesDatasheets ? scope.makers : [])]
    issues.push(...scope.issues)
  } else {
    issues.push(
      ...changesUnavailable(
        material,
        'This target can’t change what an existing Part already has: it isn’t set up to write those changes.',
      ),
    )
  }
  const placed = manufacturerDatasheetScope(
    makers,
    (subject) => selectedDatasheet(material, subject),
    madeBefore,
  )
  versions.push(...placed.versions)
  issues.push(...placed.issues)
  if (!stageCapable && (partImages.length || gapsFills.length || attachments.length)) {
    if (partImages.length) {
      issues.push(
        issue(
          'part_image_unavailable',
          'This target can’t set Part images: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
    if (gapsFills.length) {
      issues.push(
        issue(
          'gaps_fill_unavailable',
          'This target can’t fill an existing Part’s missing fields: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
    if (attachments.length) {
      issues.push(
        issue(
          'stock_images_unavailable',
          'This target can’t attach confirmed stock photos: it needs the third effects version (owned-fake-effects/3).',
        ),
      )
    }
  }
  if (!requireBoundedClosure(material.mediaInputs ?? new Map(), versions)) {
    issues.push(
      issue(
        'media_scope_limit',
        'Choose a smaller scope: one preparation supports at most 64 media versions, each crop and its photo counted, and 256 MiB of exact retained bytes.',
      ),
    )
  }
  return {
    partImages,
    gapsFills,
    existingPartChanges,
    manufacturerDatasheets: placed.manufacturerDatasheets,
    attachments: attachments.sort((a, b) => a.artifactKey.localeCompare(b.artifactKey)),
    versions,
    issues,
  }
}

/** Why a confirmed image of the lot can't be planned. */
function imageIssue(
  lotId: string,
  problem: { problem: 'failed' | 'not_ready' } | { problem: 'outside_lot'; label: string },
) {
  switch (problem.problem) {
    case 'failed':
      return issue(
        'image_derivation_failed',
        'A confirmed image of this lot couldn’t be cropped. Confirm its images again in Processing › Images.',
        lotId,
      )
    case 'not_ready':
      return issue(
        'image_not_ready',
        'A confirmed image of this lot is still being cropped. Prepare again once it is ready.',
        lotId,
      )
    case 'outside_lot':
      return issue(
        'image_source_outside_lot',
        `A confirmed image of this lot comes from “${quotedLabel(problem.label)}”, which is no longer one of its photos. Confirm its images again in Processing › Images.`,
        lotId,
      )
  }
}

/** A fact the lot's plan depends on that pass 3 couldn't establish: never read as absent. */
function factUnknown(code: string, what: string, lotId: string) {
  return issue(
    code,
    `Match couldn’t establish ${what} this lot adds to, so nothing is planned from it. Prepare again, or decide the lot again in the Match step.`,
    lotId,
  )
}

/** Names the datasheet a Part's record does, from all its lots' current Research, read once. */
function datasheetNamer(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  media: MediaSnapshotDto | undefined,
) {
  const evidence = media ?? { evidence: [] }
  const files = {
    copies: fetchedCopiesOf(evidence),
    large: largeVersionsOf(evidence),
    kinds: mediaKindsOf(evidence),
  }
  const named = new Map<string, FoundDatasheet | undefined>()

  return async (partId: string, lotId: string, own: ResearchDatasheet) => {
    if (!named.has(partId)) {
      const given = new Map<string, ResearchDatasheet | undefined>()
      for (const lot of snapshot.lots) {
        if (lot.part_subject_id === partId && !lot.retired && !lot.excluded) {
          given.set(lot.id, await currentDatasheet(client, lot.id))
        }
      }
      named.set(
        partId,
        foundDatasheet([...given.keys()], (id) => given.get(id), files),
      )
    }
    // Match may have moved on since the lot was validated, leaving nothing current to name.
    return named.get(partId) ?? foundDatasheet([lotId], () => own, files)!
  }
}

// TODO(#1492): Lots counts such a lot as ready, so the operator first hears of it here.
function datasheetFileRequired(lotId: string, found: FoundDatasheet) {
  return issue(
    'datasheet_file_required',
    `${datasheetAdvice(found, { readOn: 'elsewhere' })} ${WITHOUT_DATASHEET}`,
    lotId,
  )
}

/** The evidence a stage scope adds beyond the lots' retained manifests. */
export function stageEvidenceIds(scope: {
  partImages: readonly { version: MediaPlanEvidence }[]
  gapsFills: readonly GapsFill[]
  manufacturerDatasheets?: readonly ManufacturerDatasheet[]
  attachments: readonly AttachmentOperation[]
}) {
  const ids = new Set<string>()

  const add = (version: MediaPlanEvidence) => {
    ids.add(version.versionId)
    ids.add(version.originalVersionId)
  }

  for (const image of scope.partImages) {
    add(image.version)
  }
  for (const fill of scope.gapsFills) {
    if (fill.kind === 'datasheet') {
      add(fill.version)
    }
  }
  for (const datasheet of scope.manufacturerDatasheets ?? []) {
    add(datasheet.version)
  }
  for (const attachment of scope.attachments) {
    if (
      attachment.artifactKey === stockImageKey(attachment.stockOperationKey, attachment.versionId)
    ) {
      add(attachment)
    }
  }
  return ids
}
