import { smallerFileAdvice, TOO_LARGE_FOR_INVENTREE } from '@invimport/contracts'
import { claimsReader } from '#/execution/claims.service.ts'
import { clock } from '#/time/clock.ts'
import { labelBatchEvidence, labelEvidence } from '#/media/reads.service.ts'
import {
  catalogueEffects,
  effectsCapable,
  isEffectsPlan,
  MAX_PLAN_BYTES,
  MAX_PLAN_OPERATIONS,
  MAX_PLAN_PARTS,
  maxCatalogueEffects,
  type CompanyBinding,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import {
  datasheetPlacementAdmitted,
  existingPartChangesAdmitted,
  stageEffectsAdmitted,
  templateCreationAdmitted,
} from '#/execution/effects/effects-capability.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import { uploadsOverServerLimit } from '#/execution/effects/stock-steps.ts'
import { transaction } from '#/db/database.ts'
import {
  insertPreparation,
  insertPreparationArchive,
  insertPreparationBasis,
  insertPreparationLot,
  insertPreparationReview,
  insertPrepareCommand,
  insertPrepareOutcome,
  selectPrepareOutcome,
} from './preparation/preparations.repository.ts'
import { insertReadIntent, insertReadResult } from './target-reads.repository.ts'
import { partIdentitySatisfies } from '#/inventory/part-identity.ts'
import {
  partAttachmentsPreview,
  recordFileCountsPreview,
  supportedEffectsPreview,
} from './effects-preview.ts'
import {
  selectedPartTransfers,
  observePartTransfers,
  type ManualAttachmentRead,
} from './part-attachments.service.ts'
import type { PartTransfer } from '#/execution/attachments/part-attachment-plan.ts'
import {
  knownCompanies,
  knownPartBindings,
  knownRecordBindings,
  plannedOperations,
  supportedPlan,
} from './effects-plan.service.ts'
import { planOrder, type OrderOutcome } from './purchase-order/order-planner.ts'
import {
  askedRound,
  encodeOrderReading,
  keepOrderReading,
  sameRound,
  type AskedRound,
} from './purchase-order/order-preparation.service.ts'
import { readOrder } from './purchase-order/order-reading.service.ts'
import { partSpecReferences } from '#/capture/part-spec.ts'
import type { InventoryModelDto, InventoryMappingDto } from '@invimport/contracts'
import { planDrafts, type CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import {
  draftsOfParts,
  knownCatalogueBindings,
  lotOfDraft,
  lotOfSupplier,
  priorDraftIssues,
  priorSupplierIssues,
  partCategoryPk,
  repeatedDraftIssues,
  staffTemplateIssues,
} from './catalogue-bindings.service.ts'
import {
  catalogueDetailReads,
  madeCatalogueReads,
  type MadeBinding,
  madeRecordUsable,
  catalogueNotes,
  observeCatalogueClashes,
} from './catalogue-reads.service.ts'
import { planWithBasis } from './record-basis.service.ts'
import { planWithArchive } from './evidence-archive.service.ts'
import type { EncodedRecordBasis } from '#/execution/record-files/basis.ts'
import { draftName } from './catalogue-material.ts'
import { madePartIssue, madeRecordIssue } from './made-record-issues.ts'
import { redactRuns } from './run-access.service.ts'
import { blockedPreparation } from './preparation/preparation-issues.service.ts'
import { retainedPreparation } from './runs.service.ts'
import { matchValidationDigest } from './match/match-receipts.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type ManualEffectDto,
  type ManualPrepareScopeDto,
  type ManualIssueDto,
  type ManualPreviewDto,
  type ManualPreparationResultDto,
} from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { idempotent, appendEvent, sha256, verifyBytes } from '#/db/authority.ts'
import { fail, failDamaged } from '#/capture/model.ts'
import type { CaptureRead } from '#/capture/routes.ts'
import { encodeExecutablePlan, type ExecutablePlan } from '#/execution/media-plan.ts'
import { mediaPreview } from './media/media-preview.ts'
import { retainPreparationMedia } from './media/media-preparation.service.ts'
import { preparedPlan } from './media/media-plan.ts'
import { quotedLabel } from './issue.ts'
import { issue, type ManualMaterial } from './model.ts'
import {
  lockedCapture,
  deploymentBinding,
  historyIssues,
  currentReviews,
  requireReviews,
  type ManualConfig,
  isEffectsBinding,
  type DeploymentBinding,
  type ReviewBinding,
} from './authority.service.ts'
import {
  batchRecordTextIssues,
  draftedValueIssues,
  existingTemplateIssues,
  partTextIssues,
  repeatedParameterIssues,
  type ReadTemplate,
} from './new-record-issues.ts'
import { observeParameterValues } from './parameter-value-reads.service.ts'
import { evidenceWithinBounds, materializeWithMedia } from './media/media-material.service.ts'
import {
  commandScope,
  normalizedScope,
  warningIssues,
  checkedSelection,
} from './selection.service.ts'
import {
  decisionOf,
  matchStandings,
  publishValidations,
  runValidations,
  type MatchGateDeps,
} from './match/match-gate.service.ts'
import type { ValidationStanding } from '#/processing/match/validation.service.ts'
import {
  EMPTY_STAGE_SCOPE,
  datasheetLots,
  datasheetSubjects,
  stageScope,
} from './stage-plan.service.ts'
import { changeReads } from './change-requests.ts'
import { madeByEarlierRounds, type MadeByLot } from './earlier-rounds.service.ts'
import { MAX_GAPS_FILLS } from '#/execution/effects/stage-effects-scope.ts'
import { log } from '#/events/log.ts'

/** Report an oversized selection as a typed issue before the plan decoder refuses it. */
export function planCapacityIssue(plan: ExecutablePlan) {
  const effectsExceeded =
    isEffectsPlan(plan) &&
    (plan.parts.length > MAX_PLAN_PARTS ||
      catalogueEffects(plan).length > maxCatalogueEffects(plan.version) ||
      plan.operations.length > MAX_PLAN_OPERATIONS)
  const effectLimit = maxCatalogueEffects(
    isEffectsPlan(plan) ? plan.version : 'bench-effects-plan/1',
  )
  const fills = isEffectsPlan(plan) ? (plan.gapsFills?.length ?? 0) : 0
  if (fills > MAX_GAPS_FILLS) {
    return issue(
      'gaps_fill_capacity',
      `Choose fewer lots, or confirm fewer key parameters: one preparation fills at most ${MAX_GAPS_FILLS} missing fields of existing Parts.`,
    )
  }
  // The logo, the lots' own media and `/3`'s crops are bounded separately before the plan
  // combines them; the plan that will be approved must fit too.
  if (plan.version !== 'bench-stock-plan/1' && !evidenceWithinBounds(plan.evidence)) {
    return issue(
      'media_scope_limit',
      'Choose a smaller scope: one preparation supports at most 64 media versions, each crop and its photo and a new supplier’s logo counted, and 256 MiB of exact retained bytes.',
    )
  }
  if (effectsExceeded || Buffer.byteLength(canonical(plan)) > MAX_PLAN_BYTES) {
    return issue(
      'effects_capacity',
      `Choose fewer lots, Parts or parameters: one preparation supports at most ${MAX_PLAN_OPERATIONS} lots, ${MAX_PLAN_PARTS} Parts created by this intake, ${effectLimit} inventory effects and 256 KiB of approved plan.`,
    )
  }
  return null
}

/** Matches the `preview_bytes` and `response_bytes` checks on a retained preparation. */
export const MAX_PREVIEW_BYTES = 245760

/** Long stock notes can fill the preview the operator approves before they fill the plan. */
export function previewCapacityIssue(response: ManualPreparationResultDto) {
  return Buffer.byteLength(canonical(response)) > MAX_PREVIEW_BYTES
    ? issue(
        'preview_capacity',
        'Choose fewer lots, or shorten their stock notes: one preparation shows at most 240 KiB of detail.',
      )
    : null
}

interface PreparationContext {
  commandId: string
  capture: Awaited<ReturnType<typeof lockedCapture>>
  material: ManualMaterial
  binding: DeploymentBinding
  reviews: ReviewBinding[]
  reviewBytes: Buffer
  parts: PartBinding[]
  /** The catalogue drafts the Parts need, with any an earlier run created. */
  catalogue: CatalogueBinding[]
  /** The new suppliers the lots need, likewise. */
  companies: CompanyBinding[]
  partTransfers: PartTransfer[]
  /** Each selected lot's settled Match outcome, which pass 3 measures against. */
  matchStandings: ValidationStanding[]
  /** What earlier rounds of each lot made of its changes to an existing Part. */
  madeBefore: (lotId: string) => MadeByLot
  /** What the batch asks of a purchase order, or null for a batch with none. */
  order: AskedRound | null
}

/** The observation a draft in this scope chose a record from. */
function draftObservation({ capture, material }: PreparationContext, model: string, pk: string) {
  const chosen = material.catalogue
    .flatMap(({ names }) => names)
    .find((name) => name.model === model && name.pk === pk)
  return capture.snapshot.observations.find((item) => item.id === chosen?.observationId)
}

/** A lot of this plan whose stock is of a drafted Part. */
function lotOfPart({ capture, material }: PreparationContext, partSubjectId: string) {
  return material.effects.find(({ lot_id: lotId }) =>
    capture.snapshot.lots.some((lot) => lot.id === lotId && lot.part_subject_id === partSubjectId),
  )!.lot_id
}

function lotOfMade(context: PreparationContext, made: MadeBinding) {
  if ('kind' in made) {
    return lotOfDraft(context.material, context.parts, context.catalogue, made.draftId)
  }
  return lotOfSupplier(context.material, context.parts, made.draftId)!
}

async function boundedRead(
  read: CaptureRead,
  model: InventoryModelDto,
  pk: string,
  deadline: number,
  includeTags = false,
) {
  const remaining = Math.min(10000, deadline - clock.now())
  if (remaining <= 0) {
    throw new Error('preparation_read_budget_exceeded')
  }
  let cancelTimer: (() => void) | undefined
  try {
    return await Promise.race([
      read({ model, pk, ...(includeTags ? { includeTags: true as const } : {}) }),
      new Promise<never>((_, reject) => {
        cancelTimer = clock.after(remaining, () =>
          reject(new Error('preparation_read_budget_exceeded')),
        )
      }),
    ])
  } finally {
    cancelTimer?.()
  }
}

async function observePreparation(
  pool: Pool,
  read: CaptureRead | undefined,
  context: PreparationContext,
  deadline: number,
) {
  const requests = new Map<
    string,
    {
      model: InventoryModelDto
      pk: string
      label: string
      mapping?: InventoryMappingDto
      partIdentity?: { category_id: string; tags?: string[] }
      made?: MadeBinding
      /** What to say of a record an earlier round made, once `found` with something else, or not. */
      madeIssue?: (found: boolean) => ManualIssueDto
    }
  >()
  for (const read of madeCatalogueReads(
    draftsOfParts(context.catalogue, context.companies, context.parts),
  )) {
    requests.set(`${read.model}:${read.pk}`, {
      ...read,
      label: draftName(read.made),
      madeIssue: (found) => madeRecordIssue(read.made, lotOfMade(context, read.made), found),
    })
  }
  for (const effect of context.material.effects) {
    if (effect.part_id !== null) {
      requests.set(`part:${effect.part_id}`, {
        model: 'part',
        pk: effect.part_id,
        label: effect.part_label,
      })
    }
    if (effect.location_id) {
      requests.set(`location:${effect.location_id}`, {
        model: 'location',
        pk: effect.location_id,
        label: effect.location_label,
      })
    }
  }
  // A new location's parent must still exist on the bound target before approval.
  for (const location of context.material.locations) {
    const parent = location.spec.parent
    if (parent) {
      const observation = context.capture.snapshot.observations.find(
        (item) => item.model === 'location' && item.pk === parent,
      )
      requests.set(`location:${parent}`, {
        model: 'location',
        pk: parent,
        label: observation?.label ?? location.spec.name,
      })
    }
  }
  for (const read of catalogueDetailReads(context.catalogue, (model, pk) =>
    draftObservation(context, model, pk),
  )) {
    requests.set(`${read.model}:${read.pk}`, read)
  }
  for (const part of context.parts) {
    for (const reference of partSpecReferences(part.spec)) {
      const observation = context.capture.snapshot.observations.find(
        (item) => item.id === reference.observation_id,
      )!
      // TODO(#1633): the last read a Part cites replaces another's, so only it is compared.
      requests.set(`${reference.model}:${reference.pk}`, {
        model: reference.model,
        pk: reference.pk,
        label: observation.label,
        mapping: observation.mapping,
      })
    }
    if (part.prior) {
      requests.set(`part:${part.prior.pk}`, {
        model: 'part',
        pk: part.prior.pk,
        label: part.spec.name,
        partIdentity: {
          category_id: partCategoryPk(part, context.catalogue),
          tags: part.spec.tags,
        },
        madeIssue: (found) =>
          madePartIssue(part.spec.name, lotOfPart(context, part.subjectId), found),
      })
    }
  }
  const issues: ManualIssueDto[] = []
  const templates = new Map<string, ReadTemplate>()
  const bounded = [...requests.values()]
  for (let offset = 0; offset < bounded.length; offset += 3) {
    await Promise.all(
      bounded.slice(offset, offset + 3).map(async (request) => {
        if (clock.now() >= deadline) {
          issues.push(
            issue(
              'inventory_read_unavailable',
              'Preparation exceeded its bounded target-read budget.',
            ),
          )
          return
        }
        const intentId = randomUUID()
        await transaction(pool, async (client) => {
          await insertReadIntent(client, intentId, context, request)
        })
        let outcome: 'found' | 'unavailable' = 'unavailable'
        let label: string | null = null
        let mapping: InventoryMappingDto | undefined
        let partIdentity: { category_id: string; tags?: string[] } | undefined
        try {
          if (!read) {
            throw new Error('inventory_read_unavailable')
          }
          const observed = await boundedRead(
            read,
            request.model,
            request.pk,
            deadline,
            request.partIdentity?.tags !== undefined,
          )
          if (request.model === 'parameter_template') {
            if (!observed.templateValues) {
              throw new Error('parameter_template_rules_missing')
            }
            templates.set(request.pk, { label: observed.label, values: observed.templateValues })
          }
          label = observed.label
          mapping = observed.mapping
          if (request.partIdentity) {
            partIdentity = observed.partIdentity
          }
          outcome = 'found'
          if (request.made) {
            if (!madeRecordUsable(context.catalogue, request.made, mapping)) {
              issues.push(request.madeIssue!(true))
            }
          } else if (
            label !== request.label ||
            canonical(observed.mapping ?? null) !== canonical(request.mapping ?? null) ||
            (request.partIdentity &&
              !partIdentitySatisfies(observed.partIdentity, request.partIdentity))
          ) {
            issues.push(
              request.madeIssue?.(true) ??
                issue(
                  'target_choice_changed',
                  'An existing-record identity changed. Read it again in Capture and review the choice.',
                ),
            )
          }
        } catch (error) {
          // The issue carries none of this, so the cause is logged here.
          log.warn({
            event: 'prepare_target_read_failed',
            issue_code: 'inventory_read_unavailable',
            error,
          })
          issues.push(
            request.madeIssue?.(false) ??
              issue(
                'inventory_read_unavailable',
                'A complete target read could not be verified. No executable preparation was created.',
              ),
          )
        }
        const receipt = Buffer.from(
          canonical({
            model: request.model,
            pk: request.pk,
            outcome,
            label,
            ...(mapping ? { mapping } : {}),
            ...(partIdentity ? { partIdentity } : {}),
          }),
        )
        await transaction(pool, async (client) => {
          await insertReadResult(client, intentId, outcome, receipt)
        })
      }),
    )
  }
  issues.push(
    ...existingTemplateIssues(context.material, context.parts, context.catalogue, templates),
  )
  return { issues, templates }
}

/**
 * A plan for a real server blocks each file InvenTree 1.5.0 would refuse as too large, naming it
 * (design D6). A reused Part file or logo may come from another batch, so its label is looked up
 * wherever it is.
 */
async function oversizedUploadIssues(client: PoolClient, plan: ExecutablePlan) {
  if (!isEffectsPlan(plan) || !isRealServerVersion(plan.version)) {
    return []
  }
  const oversized = uploadsOverServerLimit(plan)
  if (!oversized.length) {
    return []
  }
  const labels = await labelEvidence(
    client,
    oversized.map((file) => file.version.evidenceId),
  )
  return oversized.map((file) => {
    const evidence = labels.find((row) => row.id === file.version.evidenceId)
    const label = evidence ? quotedLabel(evidence.label) : `File version ${file.version.versionId}`
    const { kind, mediaType } = file.version
    const size = (Number(file.version.byteSize) / (1024 * 1024)).toFixed(1)
    return issue(
      'attachment_exceeds_server_limit',
      `${label} is ${size} MiB, ${TOO_LARGE_FOR_INVENTREE}. ${smallerFileAdvice({ kind, media_type: mediaType })}`,
      file.lotId,
    )
  })
}

/** Older commands retained every issue inline. Page their replay once under the original scope. */
async function replayPreparation(
  pool: Pool,
  config: ManualConfig,
  batchId: string,
  key: string,
  response: unknown,
  commandId?: string,
): Promise<ManualPreparationResultDto> {
  if (
    response &&
    typeof response === 'object' &&
    'status' in response &&
    response.status === 'blocked' &&
    'issues' in response &&
    Array.isArray(response.issues) &&
    response.issues.length > 100
  ) {
    const issues = response.issues as ManualIssueDto[]
    // Each persisted page validates its members before the transaction commits.
    response = await transaction(pool, (client) =>
      idempotent(
        client,
        commandScope(config, 'manual_prepare_issue_pages', batchId, key),
        { digest: sha256(Buffer.from(canonical(issues))).toString('hex') },
        async () => blockedPreparation(client, batchId, await redactRuns(client, config, issues)),
        { afterEffect: true },
      ),
    )
  }
  validate('ManualPreparationResult', response)
  const result = response as ManualPreparationResultDto
  if (result.status === 'prepared') {
    return transaction(pool, async (client) => {
      const verified = await retainedPreparation(client, config, result.preparation.id)
      if (verified.row.prepare_command_id !== commandId || verified.row.batch_id !== batchId) {
        failDamaged('retained_preparation_corrupt')
      }
      return { status: 'prepared', preparation: verified.preview }
    })
  }
  if (result.status === 'blocked' && result.issues.some((issue) => issue.run_id)) {
    return {
      ...result,
      issues: await transaction(pool, (client) => redactRuns(client, config, result.issues)),
    }
  }
  return result
}

export async function prepareSelection(
  pool: Pool,
  config: ManualConfig,
  read: CaptureRead | undefined,
  batchId: string,
  key: string,
  input: ManualPrepareScopeDto,
  attachmentRead: ManualAttachmentRead | undefined,
  match: MatchGateDeps = {},
): Promise<ManualPreparationResultDto> {
  let context: PreparationContext | undefined
  const started = (await transaction(pool, (client) =>
    idempotent(
      client,
      commandScope(config, 'manual_prepare', batchId, key),
      normalizedScope(input),
      async () => {
        const claims = claimsReader(client)
        const selected = await checkedSelection(client, config, batchId, input, claims)
        if (selected.issues.length) {
          return blockedPreparation(client, batchId, selected.issues)
        }
        const reviews = await currentReviews(client, batchId, selected.material)
        if (reviews.length !== selected.material.subjects.length) {
          return {
            issues: [
              issue(
                'current_review_required',
                'Review every selected lot and its shared Part before preparing.',
              ),
            ],
          }
        }
        // A lot with an open question, a pending search or identity work, no settled
        // outcome, or a target its outcome didn't decide is blocked without a validation search.
        const binding = selected.binding!
        const parts = effectsCapable(binding.capability)
          ? await knownPartBindings(client, selected.capture.source, selected.material, claims)
          : []
        const { catalogue, refused } = await knownCatalogueBindings(
          client,
          selected.capture.source,
          selected.material,
          parts,
          claims,
        )
        const { companies, refused: refusedSuppliers } = await knownCompanies(
          client,
          selected.capture.source,
          selected.material,
          parts,
          claims,
        )
        const unusable = [
          ...priorDraftIssues(selected.material, parts, { catalogue, refused }),
          ...priorSupplierIssues(selected.material, parts, refusedSuppliers),
          ...repeatedDraftIssues(
            selected.material,
            parts,
            { catalogue, refused },
            { companies, refused: refusedSuppliers },
          ),
          ...partTextIssues(selected.material, parts, selected.capture.snapshot),
          ...repeatedParameterIssues(
            selected.material,
            parts,
            catalogue,
            selected.capture.snapshot,
          ),
          ...batchRecordTextIssues(selected.material, companies),
          ...draftedValueIssues(selected.material, parts, catalogue),
        ]
        const order = await askedRound(client, claims, {
          source: selected.capture.source,
          snapshot: selected.capture.snapshot,
          material: selected.material,
          parts,
          companies,
          capability: binding.capability,
        })
        unusable.push(...(order?.issues ?? []))
        if (unusable.length) {
          return blockedPreparation(client, batchId, unusable)
        }
        // Before its name is looked for: InvenTree has the company its earlier round made.
        const changed = refusedSuppliers.find(({ binding }) => !binding.onlyForParts)
        if (changed) {
          fail(changed.code, 409)
        }
        const gate = await matchStandings(client, match, selected.material, parts)
        if (gate.issues.length) {
          return blockedPreparation(client, batchId, gate.issues)
        }
        const commandId = randomUUID()
        const reviewBytes = Buffer.from(canonical(reviews))
        // A fill lot's selected datasheet PDF becomes its datasheet fill, not a Part attachment.
        const datasheets = datasheetSubjects(
          selected.capture.snapshot,
          selected.material,
          new Map(gate.standings.map((standing) => [standing.lotId, decisionOf(standing)])),
        )
        const selectedTransfers = effectsCapable(binding.capability)
          ? await selectedPartTransfers(
              client,
              selected.capture.source,
              selected.material,
              parts,
              stageEffectsAdmitted(binding.capability),
              datasheetPlacementAdmitted(binding.capability),
              claims,
            )
          : { transfers: [], issue: null }
        if (selectedTransfers.issue) {
          return blockedPreparation(client, batchId, [selectedTransfers.issue])
        }
        const partTransfers = selectedTransfers.transfers.filter(
          (transfer) => !datasheets.has(transfer.partSubjectId) || transfer.prior,
        )
        await insertPrepareCommand(
          client,
          commandId,
          batchId,
          config,
          binding,
          selected.material,
          reviewBytes,
        )
        context = {
          commandId,
          capture: selected.capture,
          material: selected.material,
          binding,
          reviews,
          reviewBytes,
          parts,
          catalogue,
          companies,
          partTransfers,
          matchStandings: gate.standings,
          madeBefore: await madeByEarlierRounds(
            client,
            config.targetId,
            batchId,
            selected.material,
            claims,
          ),
          order,
        }
        await appendEvent(client, selected.capture.streamId, 'manual_preparation_started', {
          batch_id: batchId,
          command_id: commandId,
        })
        return { command_id: commandId }
      },
    ),
  )) as { command_id?: string; issues?: ManualIssueDto[]; issue_groups?: string }
  if (started.issues) {
    return replayPreparation(pool, config, batchId, key, {
      status: 'blocked',
      issues: started.issues,
      ...(started.issue_groups ? { issue_groups: started.issue_groups } : {}),
    })
  }
  const previous = await selectPrepareOutcome(pool, started.command_id)
  if (previous[0]) {
    verifyBytes(previous[0].response_bytes, previous[0].response_digest)
    const retained: unknown = strictJson(previous[0].response_bytes.toString('utf8'))
    return replayPreparation(pool, config, batchId, key, retained, started.command_id)
  }
  if (!context) {
    fail('preparation_in_progress', 409)
  }
  const retained = context
  const deadline = clock.now() + 30000
  const readIssues = await observeCatalogueClashes(
    pool,
    match.reader,
    { batchId, commandId: retained.commandId },
    retained,
    deadline,
  )
  if (!templateCreationAdmitted(retained.binding.capability)) {
    readIssues.push(
      ...staffTemplateIssues(retained.material, retained.parts, retained.catalogue, readIssues),
    )
  }
  const observed = await observePreparation(pool, read, retained, deadline)
  readIssues.push(
    ...observed.issues,
    ...(await observeParameterValues(
      pool,
      match.reader,
      { batchId, commandId: retained.commandId },
      retained,
      observed.templates,
      deadline,
    )),
  )
  readIssues.push(
    ...(await observePartTransfers(
      pool,
      attachmentRead,
      {
        batchId,
        commandId: retained.commandId,
        targetId: config.targetId,
        contextId: config.targetContextId,
        originalSourceKey: retained.capture.originalSourceKey,
        transfers: retained.partTransfers,
      },
      deadline,
    )),
  )
  // Pass 3: Match's search rerun as preparation target reads, within the same read budget.
  const validations = await runValidations(
    pool,
    match,
    { batchId, commandId: retained.commandId },
    retained.matchStandings,
    deadline,
    changeReads(retained.material, retained.matchStandings, {
      drafts: planDrafts(retained),
      madeBefore: retained.madeBefore,
      changesExistingParts: existingPartChangesAdmitted(retained.binding.capability),
      ...(datasheetPlacementAdmitted(retained.binding.capability)
        ? { datasheetLots: datasheetLots(retained.capture.snapshot, retained.material) }
        : {}),
    }),
  )
  const orderReading = retained.order
    ? await readOrder(
        pool,
        match.orders,
        { batchId, commandId: retained.commandId },
        retained.order.request,
        retained.capture.originalSourceKey,
        deadline,
      )
    : null
  if (retained.order && !orderReading) {
    readIssues.push(
      issue(
        'inventory_read_unavailable',
        'InvenTree couldn’t show this batch’s purchase order in full. No executable preparation was created; prepare again.',
      ),
    )
  }
  const notes = readIssues.length
    ? []
    : await catalogueNotes(match.reader, retained.catalogue, deadline)
  return transaction(pool, async (client) => {
    const claims = claimsReader(client)
    const capture = await lockedCapture(client, config, batchId)
    const material = await materializeWithMedia(
      client,
      config,
      capture.snapshot,
      retained.material.selected,
    )
    const binding = await deploymentBinding(client, config)
    const reviews = await currentReviews(client, batchId, material)
    const issues = [...readIssues, ...material.issues, ...warningIssues(material)]
    issues.push(
      ...(await historyIssues(
        client,
        config,
        capture.source,
        material,
        capture.guard.activeRunId,
        claims,
      )),
    )
    issues.push(
      ...(await publishValidations(
        client,
        config,
        { batchId, commandId: retained.commandId },
        validations,
      )),
    )
    // Lots' confirmed images and gaps fills, from their outcomes and pass 3's reads.
    const stage = binding
      ? await stageScope(
          client,
          config,
          capture.snapshot,
          material,
          retained.parts,
          new Map(
            validations.flatMap((validation) =>
              validation.stage ? [[validation.standing.lotId, validation.stage] as const] : [],
            ),
          ),
          stageEffectsAdmitted(binding.capability),
          {
            confirmedFills: match.confirmedFills,
            changesExistingParts: existingPartChangesAdmitted(binding.capability),
            placesDatasheets: datasheetPlacementAdmitted(binding.capability),
            drafts: planDrafts(retained),
            madeBefore: retained.madeBefore,
            order: retained.order ?? undefined,
          },
        )
      : EMPTY_STAGE_SCOPE
    issues.push(...stage.issues)
    for (const fill of stage.gapsFills) {
      if (
        fill.kind === 'datasheet' &&
        retained.partTransfers.some(
          (transfer) =>
            transfer.prior &&
            transfer.part === fill.part &&
            transfer.version.blobDigest === fill.version.blobDigest,
        )
      ) {
        issues.push(
          issue(
            'datasheet_transfer_conflict',
            'This PDF already has a recorded upload to the Part. Check the existing attachment before confirming a datasheet.',
          ),
        )
      }
    }
    const order = await askedRound(client, claims, {
      source: capture.source,
      snapshot: capture.snapshot,
      material,
      parts: retained.parts,
      companies: retained.companies,
      capability: binding?.capability,
    })
    const changed =
      !sameRound(order, retained.order) ||
      !material.bytes.equals(retained.material.bytes) ||
      canonical(reviews) !== retained.reviewBytes.toString('utf8') ||
      canonical(binding) !== canonical(retained.binding)
    if (changed) {
      issues.push(
        issue(
          'stale_preparation',
          'Selected facts, reviews or target binding changed while preparation was reading. Review the current values.',
        ),
      )
    }
    let plan: ExecutablePlan | null = null
    let basis: EncodedRecordBasis | null = null
    let archived: Awaited<ReturnType<typeof planWithArchive>> | null = null
    let ordered: OrderOutcome | null = null
    let orderBytes: Buffer | null = null
    if (!issues.length && isEffectsBinding(binding)) {
      const records = {
        ...(await knownRecordBindings(client, capture.source, material, retained.parts, claims)),
        // Those the reads were made for: approval refuses a plan whose drafts a round made since.
        companies: retained.companies,
        catalogue: retained.catalogue,
      }
      if (order && orderReading) {
        ordered = planOrder({
          ...order,
          reading: orderReading,
          finishes: input.finishes_order,
          operations: plannedOperations(binding.capability, material, retained.parts, records),
          parts: retained.parts,
          changes: stage.existingPartChanges,
          companies: records.companies,
        })
        const kept = encodeOrderReading({
          ...order,
          reading: orderReading,
          finishes: ordered.order?.finishes ?? false,
        })
        issues.push(...ordered.issues, ...('issue' in kept ? [kept.issue] : []))
        orderBytes = 'bytes' in kept ? kept.bytes : null
      }
      if (!issues.length) {
        plan = supportedPlan(
          binding,
          capture.sourceId,
          capture.originalSourceKey,
          material,
          retained.parts,
          retained.partTransfers,
          records,
          stage,
          ordered ?? undefined,
        )
      }
    } else if (!issues.length) {
      plan = preparedPlan(binding!, capture.sourceId, capture.originalSourceKey, material)
    }
    if (plan) {
      requireReviews(material, reviews)
      if (isEffectsPlan(plan)) {
        const named = await planWithBasis(client, config, match.processing, capture.snapshot, plan)
        basis = named.basis
        archived = await planWithArchive(
          client,
          named.plan,
          named.evidence,
          input.attaches_archive !== false,
        )
        plan = archived.plan
      }
      const capacity = planCapacityIssue(plan)
      if (capacity) {
        issues.push(capacity)
      }
      issues.push(...(await oversizedUploadIssues(client, plan)))
    }
    let response: ManualPreparationResultDto
    if (issues.length || !plan) {
      response = await blockedPreparation(client, batchId, issues)
    } else {
      const encoded = encodeExecutablePlan(plan)
      const preparationId = randomUUID()
      const evidenceLabels = new Map<string, string>()
      if (plan.version !== 'bench-stock-plan/1' && plan.attachments.length) {
        const labels = await labelBatchEvidence(
          client,
          batchId,
          plan.attachments.map((attachment) => attachment.evidenceId),
        )
        for (const evidence of labels) {
          evidenceLabels.set(evidence.id, evidence.label)
        }
      }
      const fileCounts = isEffectsPlan(plan) ? recordFileCountsPreview(plan) : undefined
      const preview: ManualPreviewDto = {
        id: preparationId,
        batch_id: batchId,
        selected_lot_ids: material.selected,
        remaining_lot_ids: capture.snapshot.lots
          .filter((value) => !material.selected.includes(value.id))
          .map((value) => value.id)
          .sort(),
        plan_sha256: encoded.digest.toString('hex'),
        review_fingerprint: sha256(retained.reviewBytes).toString('hex'),
        target_revision: binding!.targetRevision,
        capability: plan.capability,
        effects: isEffectsPlan(plan)
          ? material.effects.map((effect) => {
              const operation = plan.operations.find(
                (operation) => operation.operationKey === effect.lot_id,
              )!
              // A reused Part or new-location output is shown as the exact PK the plan binds.
              let shown: ManualEffectDto = effect
              if (operation.part !== null && shown.part_id === null) {
                const { part_operation_key: _key, ...fields } = shown
                shown = { ...fields, part_id: operation.part }
              }
              if (operation.location !== null && shown.location_operation_key) {
                const { location_operation_key: _location, ...fields } = shown
                shown = { ...fields, location_id: operation.location } as ManualEffectDto
              }
              return shown
            })
          : material.effects,
        ...(isEffectsPlan(plan)
          ? {
              supported_effects: supportedEffectsPreview(plan),
              part_attachments: partAttachmentsPreview(plan, material.effects),
              ...(notes.length ? { catalogue_notes: notes } : {}),
              ...(fileCounts ? { record_file_counts: fileCounts } : {}),
              ...(ordered?.preview ? { order_plan: ordered.preview } : {}),
              ...(archived?.preview ? { evidence_archive: archived.preview } : {}),
            }
          : {}),
        ...mediaPreview(plan, capture.snapshot, evidenceLabels),
      }
      validate('ManualPreview', preview)
      const prepared: ManualPreparationResultDto = { status: 'prepared', preparation: preview }
      const tooLarge = previewCapacityIssue(prepared)
      if (tooLarge) {
        response = await blockedPreparation(client, batchId, [tooLarge])
      } else {
        await insertPreparation(
          client,
          preparationId,
          batchId,
          retained.commandId,
          config,
          BigInt(binding!.targetRevision),
          encoded,
          retained.reviewBytes,
          sha256(retained.reviewBytes),
          material,
          Buffer.from(canonical(preview)),
          await matchValidationDigest(client, batchId, retained.commandId),
        )
        if (basis) {
          await insertPreparationBasis(client, preparationId, basis)
        }
        if (archived?.list) {
          await insertPreparationArchive(client, preparationId, archived.list)
        }
        if (orderBytes) {
          await keepOrderReading(client, retained.commandId, orderBytes)
        }
        if (plan.version !== 'bench-stock-plan/1') {
          await retainPreparationMedia(client, batchId, preparationId, config.actorId, material)
        }
        for (const review of reviews) {
          await insertPreparationReview(client, batchId, preparationId, review)
        }
        for (const effect of material.effects) {
          const review = reviews.find((value) => value.subjectId === effect.lot_id)!
          await insertPreparationLot(client, batchId, preparationId, effect, review, capture)
        }
        response = prepared
      }
    }
    validate('ManualPreparationResult', response)
    const bytes = Buffer.from(canonical(response))
    await insertPrepareOutcome(client, retained.commandId, bytes)
    await appendEvent(
      client,
      capture.streamId,
      response.status === 'prepared' ? 'manual_prepared' : 'manual_preparation_blocked',
      { batch_id: batchId, command_id: retained.commandId },
    )
    return response
  })
}
