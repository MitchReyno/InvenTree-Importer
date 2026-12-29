import { issue } from './issue.ts'
import { lotStockDetails, reviewedStockDetails, type LotStockDetails } from './stock-details.ts'
import { captureContextRecords } from '#/capture/context-input.ts'
import { validatePartSpec, PartSpecError } from '#/capture/part-spec.ts'
import { locationCreateKey, logicalEffectKey } from '#/execution/effects/effects-plan.ts'
import type { CapturePartSpecDto } from '@invimport/contracts'
import {
  manufacturerDraft,
  neededDrafts,
  refusedDraftIssue,
  reviewedDrafts,
  type MaterialCatalogueDraft,
} from './catalogue-material.ts'
import type { LotPartChanges } from './existing-part-choices.ts'
import type { CaptureSnapshotDto, ManualEffectDto, ManualIssueDto } from '@invimport/contracts'
import {
  agentIssues,
  type LotAgentUse,
  defaultLocationDraft as sharedDefaultLocationDraft,
  batchSupplierDraftId,
  mappedPartSpec,
  partSpecSupplierDraftId,
  resolveLotLocation,
  supplierDraft,
  storedPartSpec,
  storedText,
  type LotLocationGroups,
  type LotLocationResolution,
  type AgentStock,
  type AgentValueSource,
} from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { fail } from '#/capture/model.ts'
import { sha256 } from '#/db/authority.ts'
import type { PartAgentUse } from '#/processing/field-questions.service.ts'
import { sessionBlockIssues, type SessionBlocks } from '#/processing/flags/session-blocks.ts'
import type { MediaInputs, MediaInputVersion } from '#/media/inputs.service.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import {
  EMPTY_REVIEW_CONTEXT,
  type CaptureReviewContext,
  type IssueDispositionRecord,
} from '#/capture/review-context.service.ts'

export { issue }

/**
 * The most bytes one subject's review holds: the `manual_review` check, and what `strictJson`
 * reads by default. A lot's facts repeat parts of its snapshot (at most 240 KiB); anything added
 * from outside it must have a small fixed bound.
 */
export const MAX_REVIEW_BYTES = 256 * 1024

export interface SubjectDependency {
  subjectId: string
  bytes: Buffer
  digest: Buffer
  /** Digest of the subject's facts alone; warning dismissals bind to it. */
  factDigest: Buffer
}

/** Deterministic warnings: each needs a fix or a recorded reasoned dismissal before review. */
export type ReviewWarningCode = 'no_supporting_evidence' | 'possible_duplicate_part'

export interface ReviewWarning {
  code: ReviewWarningCode
  message: string
  subjectId: string
  lotId: string | null
  factDigest: string
  disposition: IssueDispositionRecord | null
}

/** A reviewed new-location draft: the parent is an existing observed location PK or null. */
export interface MaterialLocation {
  draftId: string
  spec: { name: string; description: string; parent: string | null }
}
/** A reviewed new-supplier draft; the logo is resolved to retained media at preparation. */
export interface MaterialCompany {
  draftId: string
  spec: { name: string; description: string; isManufacturer: boolean }
  logo: { evidence_id: string; version_id: string } | null
  /** The ready logo version, then its original when it is a crop; set only with media. */
  logoVersions?: MediaInputVersion[]
  /** Parts name it and the batch's settings don't. */
  onlyForParts?: true
  /** With `onlyForParts`, the selected lots whose Parts name it. */
  lotIds?: string[]
}

/**
 * What a lot's plan takes from outside its Capture facts: its confirmed images (each role,
 * place and crop) and its confirmed key-parameter fills. Bound into the lot's review facts, so
 * changing either needs that lot reviewed again.
 */
export interface LotStageInputs {
  /** In the selection's order; canonical fact bytes hold no numbers, so the order is the place. */
  images: {
    role: 'part_image' | 'stock_image'
    evidence_id: string
    version_id: string
    recipe_sha256: string
  }[]
  fills: { part_pk: string; template_pk: string; value: string }[]
  /** What it changes of the existing Part it uses now; absent when nothing. */
  changes?: LotPartChanges
  /** The agent values the lot uses and what blocks it (design D9); absent when there are none. */
  agent?: LotAgentUse
  /**
   * The output behind each accepted stock value. The plan keeps it; the lot's review doesn't, so an
   * output that gives the same value again keeps the review.
   */
  sources?: AgentValueSource[]
  /** The stock details its accepted agent values fill, bound as the lot's `stockDetails`. */
  stock?: AgentStock
}

export interface ManualMaterial {
  selected: string[]
  parts: { subjectId: string; spec: CapturePartSpecDto }[]
  /** The new-location and new-supplier drafts the selected lots would create. */
  locations: MaterialLocation[]
  companies: MaterialCompany[]
  /** The catalogue drafts the new Parts need; none where the deployment can't create them. */
  catalogue: MaterialCatalogueDraft[]
  partDestinations: Map<string, string | null>
  effects: ManualEffectDto[]
  /** Each selected lot's stock details, which `stockDetailIssues` judges by the deployment. */
  stockDetails: ReadonlyMap<string, LotStockDetails>
  /** Each selected lot's confirmed changes to the existing Part it uses. */
  partChanges: ReadonlyMap<string, LotPartChanges>
  /** Each selected lot's confirmed gaps fills, for every Part it was matched to. */
  partFills: ReadonlyMap<string, LotStageInputs['fills']>
  subjects: SubjectDependency[]
  issues: ManualIssueDto[]
  warnings: ReviewWarning[]
  bytes: Buffer
  digest: Buffer
  mediaConfigured?: true
  mediaInputs?: ReadonlyMap<string, MediaInputs>
  /**
   * The Parts whose attachment is chosen, as a file or as none. No review binds a declined one:
   * it adds nothing to the plan, and approval reads it again.
   */
  partAttachments?: ReadonlyMap<string, 'selected' | 'declined'>
}

export const WARNING_CODES: readonly ReviewWarningCode[] = [
  'no_supporting_evidence',
  'possible_duplicate_part',
]

const WARNING_MESSAGES: Record<ReviewWarningCode, string> = {
  no_supporting_evidence:
    'No note or linked media on this lot, its Part proposal or its predecessors supports it.',
  possible_duplicate_part:
    'Another Part proposal in this batch chooses the same existing Part. Share one proposal unless they differ.',
}

/** Successors inherit predecessor evidence; lineage depth is bounded by subject capacity. */
const MAX_LINEAGE_DEPTH = 100

/** Issue messages hold 256 characters; a long exclusion reason is shortened to fit. */
function clipReason(reason: string) {
  const characters = Array.from(reason)
  return characters.length > 200 ? `${characters.slice(0, 199).join('')}…` : reason
}

type Lot = CaptureSnapshotDto['lots'][number]
type Part = CaptureSnapshotDto['parts'][number]

export function ancestorLotIds(context: CaptureReviewContext, lotId: string): string[] {
  const found = new Set<string>()
  let frontier = context.predecessors.get(lotId) ?? []
  for (let depth = 0; frontier.length && depth < MAX_LINEAGE_DEPTH; depth += 1) {
    const next: string[] = []
    for (const id of frontier) {
      if (!found.has(id)) {
        found.add(id)
        next.push(...(context.predecessors.get(id) ?? []))
      }
    }
    frontier = next
  }
  return [...found].sort()
}

function activePartIds(snapshot: CaptureSnapshotDto, context: CaptureReviewContext) {
  const ids = new Set<string>()
  for (const lot of snapshot.lots) {
    if (lot.part_subject_id && !context.retiredLotIds.has(lot.id)) {
      ids.add(lot.part_subject_id)
    }
  }
  return ids
}

function duplicatesExistingPart(
  snapshot: CaptureSnapshotDto,
  context: CaptureReviewContext,
  part: Part,
) {
  if (part.choice.mode !== 'set') {
    return false
  }
  const pk = part.choice.value.pk
  const active = activePartIds(snapshot, context)
  return snapshot.parts.some(
    (other) =>
      other.id !== part.id &&
      active.has(other.id) &&
      other.choice.mode === 'set' &&
      other.choice.value.pk === pk,
  )
}

function hasSupportingEvidence(
  snapshot: CaptureSnapshotDto,
  context: CaptureReviewContext,
  lot: Lot,
  mediaSubjects: ReadonlySet<string>,
) {
  const evidenceSubjects = new Set([lot.id, ...ancestorLotIds(context, lot.id)])
  if (lot.part_subject_id) {
    evidenceSubjects.add(lot.part_subject_id)
  }
  const noted = snapshot.notes.some(
    (note) =>
      note.subject_id !== null && evidenceSubjects.has(note.subject_id) && note.text.trim() !== '',
  )
  return noted || [...evidenceSubjects].some((subjectId) => mediaSubjects.has(subjectId))
}

function currentDisposition(
  context: CaptureReviewContext,
  subjectId: string,
  code: ReviewWarningCode,
  factDigest: string,
) {
  const records = context.dispositions.get(subjectId) ?? []
  const matching = records.find(
    (record) => record.code === code && record.dependencyDigest === factDigest,
  )
  return matching ?? null
}

const unresolvedLocation = { mode: 'unknown' } as const

export type LocationDraft = NonNullable<ReturnType<typeof sharedDefaultLocationDraft>>['value']

/** A new-location draft as a plan holds it. */
export const locationSpec = ({ name, description, parent }: LocationDraft) => ({
  name: storedText(name),
  description: storedText(description),
  parent: parent?.pk ?? null,
})

/** The Default-location draft, shaped for the plan; validity is shared with the records read. */
function defaultLocationDraft(
  snapshot: CaptureSnapshotDto,
): { location: MaterialLocation; label: string; parentValid: boolean } | null {
  const draft = sharedDefaultLocationDraft(snapshot)
  if (!draft) {
    return null
  }
  return {
    location: {
      draftId: draft.draftId,
      spec: locationSpec(draft.value),
    },
    label: `${storedText(draft.value.name) || draft.value.name} (new location)`,
    parentValid: draft.parentValid,
  }
}

/** A new supplier as a plan holds it, once per run whatever names it. */
function newSupplier(snapshot: CaptureSnapshotDto, draftId: string | null): MaterialCompany | null {
  const draft = draftId === null ? undefined : supplierDraft(snapshot, draftId)
  if (draftId === null || !draft) {
    return null
  }
  return {
    draftId,
    spec: {
      name: storedText(draft.value.name),
      description: storedText(draft.value.description),
      isManufacturer: draft.value.also_manufacturer,
    },
    logo: draft.value.logo,
  }
}

/** Null for a lot or batch source, which the lot and its effective location already show. */
function locationSourceFact(resolution: LotLocationResolution) {
  if (resolution.status === 'resolved' && resolution.source === 'part') {
    return { scope: 'part' }
  }
  if (resolution.status === 'resolved' && resolution.source === 'group') {
    return { scope: 'group', groupIds: resolution.group_ids }
  }
  return null
}

const digestOf = (value: unknown) => sha256(Buffer.from(canonical(value))).toString('hex')

/**
 * Fills are held by digest: a lot keeps those confirmed for every Part it was matched to. So are
 * the agent values the lot uses, whose texts come from outside the snapshot.
 */
function stageInputFacts(inputs: LotStageInputs | undefined) {
  if (!inputs) {
    return null
  }
  const { images, fills, changes, agent } = inputs
  return {
    images,
    fillsSha256: fills.length ? digestOf(fills) : null,
    ...(changes ? { existingPartChangesSha256: digestOf(changes) } : {}),
    ...(agent ? { agentSha256: digestOf(agent) } : {}),
  }
}

function withAgentSpecs(
  snapshot: CaptureSnapshotDto,
  uses: ReadonlyMap<string, PartAgentUse>,
): CaptureSnapshotDto {
  if (!uses.size) {
    return snapshot
  }
  return {
    ...snapshot,
    parts: snapshot.parts.map((part) => {
      const spec = uses.get(part.id)?.filled?.spec
      return spec && part.choice.mode === 'create'
        ? { ...part, choice: { ...part.choice, spec } }
        : part
    }),
  }
}

/** Accepted agent values by the subject they fill and the output that gave them (design D9). */
function valueSources(sources: ReadonlyMap<string, readonly AgentValueSource[]>) {
  return [...sources]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([subjectId, values]) => {
      const outputs = new Map<string, { stage: string; fields: string[] }>()
      for (const { field, step, proposal_id: proposalId } of values) {
        const output = outputs.get(proposalId) ?? { stage: step, fields: [] }
        output.fields.push(field)
        outputs.set(proposalId, output)
      }
      return [...outputs].map(([proposalId, { stage, fields }]) => ({
        subjectId,
        proposalId,
        stage,
        fields: fields.sort(),
      }))
    })
}

/** What stops a new Part's spec being used: a stale observation or draft, or a wrong pairing. */
function partSpecIssue(snapshot: CaptureSnapshotDto, spec: CapturePartSpecDto, lotId: string) {
  try {
    validatePartSpec(
      spec,
      snapshot.target_context_id,
      snapshot.observations,
      snapshot.catalogue_drafts,
      snapshot,
    )
    return null
  } catch (error) {
    if (!(error instanceof PartSpecError)) {
      throw error
    }
    return issue(
      error.code,
      'Mapped category, parameter or company observations are incompatible.',
      lotId,
    )
  }
}

/** Exact selected dependency closure: explicit overrides exclude irrelevant default changes. */
export function materialize(
  captured: CaptureSnapshotDto,
  selectedIds: string[],
  mediaDigests: ReadonlyMap<string, string> = new Map(),
  context: CaptureReviewContext = EMPTY_REVIEW_CONTEXT,
  /** Subjects present media supports, including retired predecessors; never sealed. */
  mediaSubjects: ReadonlySet<string> = new Set(),
  /** Groups holding each lot's linked evidence; null while media membership is unknown. */
  lotGroups: LotLocationGroups | null = null,
  /** Lots' confirmed images and fills; a lot with neither has no entry. */
  stageInputs: ReadonlyMap<string, LotStageInputs> = new Map(),
  /** What Parts take from their agent values (design D9); one with none has no entry. */
  partUses: ReadonlyMap<string, PartAgentUse> = new Map(),
  /** What sessions raised that blocks a lot. No review binds it: settling one changes no fact. */
  sessionBlocks: ReadonlyMap<string, SessionBlocks> = new Map(),
  /** Whether the deployment can create catalogue drafts. */
  createsCatalogue = false,
): ManualMaterial {
  // The plan, and the Part's review, use the spec with its accepted values.
  const snapshot = withAgentSpecs(captured, partUses)
  const selected = [...selectedIds].sort()
  const locationDraft = defaultLocationDraft(snapshot)
  const supplier = newSupplier(snapshot, batchSupplierDraftId(snapshot.settings_intent?.value))
  const partSuppliers = new Map<string, MaterialCompany>()
  const usedLocationDrafts = new Map<string, MaterialLocation>()
  const issues: ManualIssueDto[] = []
  const effects: ManualEffectDto[] = []
  const stockDetails = new Map<string, LotStockDetails>()
  const newParts = new Map<string, CapturePartSpecDto>()
  const catalogue = new Map<string, MaterialCatalogueDraft>()
  const partChanges = new Map<string, LotPartChanges>()
  const partDestinations = new Map<string, string | null>()
  const subjects = new Map<string, SubjectDependency>()
  const warnings = new Map<string, ReviewWarning>()

  /** Seals a subject's facts with its current dispositions and predecessor IDs. */
  function retain(
    subjectId: string,
    lotId: string | null,
    facts: unknown,
    raised: ReviewWarningCode[],
    predecessorLotIds: string[] = [],
    dismissalFacts: unknown = facts,
  ) {
    const factDigest = sha256(Buffer.from(canonical(dismissalFacts)))
    const factHex = factDigest.toString('hex')
    const dispositions: IssueDispositionRecord[] = []
    for (const code of raised) {
      const disposition = currentDisposition(context, subjectId, code, factHex)
      if (disposition) {
        dispositions.push(disposition)
      }
      warnings.set(`${subjectId}:${code}`, {
        code,
        message: WARNING_MESSAGES[code],
        subjectId,
        lotId,
        factDigest: factHex,
        disposition,
      })
    }
    const bytes = Buffer.from(
      canonical({
        version: 'manual-subject-review/3',
        facts,
        dispositions: dispositions.map((value) => ({
          id: value.id,
          code: value.code,
          reason: value.reason,
        })),
        predecessorLotIds,
      }),
    )
    subjects.set(subjectId, { subjectId, bytes, digest: sha256(bytes), factDigest })
  }

  /** Adds a draft the lot's plan creates, or the issue that InvenTree would refuse it. */
  function useDraft(draft: Omit<MaterialCatalogueDraft, 'lotIds'>, lotId: string) {
    const { draftId } = draft.record
    const lotIds = [...(catalogue.get(draftId)?.lotIds ?? []), lotId]
    catalogue.set(draftId, { ...draft, lotIds })
    const blocked = refusedDraftIssue(draft.record, lotId)
    if (blocked) {
      issues.push(blocked)
    }
  }

  /** Adds a new supplier a Part names, unless the batch's own create makes it. */
  function useSupplier(draftId: string | null, lotId: string) {
    const named = newSupplier(snapshot, draftId)
    if (named && named.draftId !== supplier?.draftId) {
      const lotIds = [...(partSuppliers.get(named.draftId)?.lotIds ?? []), lotId]
      partSuppliers.set(named.draftId, { ...named, onlyForParts: true, lotIds })
    }
    return named !== null
  }

  /** A lot's changes to its existing Part, with the companies they draft. */
  function useChanges(lotId: string, changes: LotPartChanges) {
    partChanges.set(lotId, changes)
    for (const { role, company } of changes.companies) {
      if ('pk' in company) {
        continue
      }
      if (role === 'supplier' && createsCatalogue && useSupplier(company.draft_id, lotId)) {
        continue
      }
      const draft = manufacturerDraft(company.draft_id, snapshot.catalogue_drafts)
      if (draft && createsCatalogue) {
        useDraft(draft, lotId)
      } else {
        issues.push(
          issue(
            'catalogue_draft_unplanned',
            `This lot’s ${role} part uses a new ${role}, which this deployment can’t create yet.`,
            lotId,
          ),
        )
      }
    }
  }

  if (snapshot.archived) {
    issues.push(issue('batch_archived', 'Resume this batch before reviewing or approving.'))
  }
  for (const lotId of selected) {
    const lot = snapshot.lots.find((value) => value.id === lotId)
    if (!lot) {
      issues.push(
        issue('lot_not_found', 'The selected physical lot does not belong to this batch.', lotId),
      )
      continue
    }
    if (context.retiredLotIds.has(lotId)) {
      issues.push(
        issue('lot_retired', 'This lot was split or merged; review its successor lots.', lotId),
      )
      continue
    }
    if (lot.excluded) {
      issues.push(
        issue(
          'lot_excluded',
          `Excluded: ${clipReason(lot.excluded.reason)}. Include it again to add it.`,
          lotId,
        ),
      )
      continue
    }
    const part = snapshot.parts.find((value) => value.id === lot.part_subject_id)
    const agent = stageInputs.get(lotId)?.agent
    // An accepted agent quantity is planned as given; the field model decides whose quantity it is.
    const quantity: CaptureSnapshotDto['defaults']['quantity'] =
      agent?.quantity !== undefined
        ? { mode: 'set', value: agent.quantity }
        : lot.quantity.mode === 'inherit'
          ? snapshot.defaults.quantity
          : lot.quantity
    const resolution = resolveLotLocation(snapshot, lot, lotGroups)
    const location = resolution.status === 'resolved' ? resolution.location : unresolvedLocation
    const draftLocation =
      resolution.status === 'resolved' && resolution.source === 'batch' && location.mode === 'unset'
        ? locationDraft
        : null
    const placed = location.mode === 'set' || location.mode === 'clear' || draftLocation !== null
    if (draftLocation && !draftLocation.parentValid) {
      issues.push(
        issue(
          'location_draft_parent_invalid',
          "The new location's parent no longer matches a retained location. Choose its parent again.",
          lotId,
        ),
      )
    }
    if (!part || (part.choice.mode !== 'set' && part.choice.mode !== 'create')) {
      issues.push(
        issue(
          'part_choice_required',
          'Explicitly choose a new Part or an observed existing Part for this lot.',
          lotId,
        ),
      )
    }
    const agentBlocks = agentIssues(agent)
    issues.push(
      ...[...agentBlocks, ...sessionBlockIssues(sessionBlocks.get(lotId))].map(({ code, detail }) =>
        issue(code, detail, lotId),
      ),
    )
    if (quantity.mode !== 'set') {
      issues.push(
        issue('quantity_required', 'Choose an exact positive quantity for this lot.', lotId),
      )
    } else if (
      lot.origin === 'agent' &&
      lot.quantity.mode === 'inherit' &&
      agent?.quantity === undefined &&
      !agentBlocks.length
    ) {
      // An AI lot's count is only an estimate: the operator accepts or replaces it on the lot,
      // never through the batch default.
      issues.push(
        issue(
          'quantity_required',
          'Accept or replace the estimated quantity on this lot before approving it.',
          lotId,
        ),
      )
    }
    if (resolution.status === 'conflict') {
      issues.push(
        issue(
          'location_conflict',
          'Evidence groups for this lot assign different locations. Choose a lot, shared Part or single group location.',
          lotId,
        ),
      )
    } else if (resolution.status === 'groups_unavailable') {
      issues.push(
        issue(
          'location_groups_unavailable',
          'Evidence group locations could not be confirmed. Retry when media is available or choose a lot location.',
          lotId,
        ),
      )
    } else if (!placed) {
      issues.push(
        issue(
          'location_required',
          'Choose an observed location or explicitly choose no location.',
          lotId,
        ),
      )
    }
    const notes = snapshot.notes.filter(
      (value) =>
        value.subject_id === null || value.subject_id === lotId || value.subject_id === part?.id,
    )
    if (part?.choice.mode === 'create') {
      partDestinations.set(part.id, null)
    } else if (part?.choice.mode === 'set') {
      partDestinations.set(part.id, part.choice.value.pk)
    }
    if (part) {
      const use = partUses.get(part.id)
      const drafts =
        part.choice.mode === 'create'
          ? reviewedDrafts(part.choice.spec, snapshot.catalogue_drafts)
          : []
      const partSupplier =
        part.choice.mode === 'create'
          ? newSupplier(snapshot, partSpecSupplierDraftId(part.choice.spec))
          : null
      const partFacts = {
        version: 'manual-part-review/2',
        captureContext: captureContextRecords(snapshot, null),
        mediaDigest: mediaDigests.get(part.id) ?? null,
        batchId: snapshot.id,
        title: snapshot.title,
        targetContextId: snapshot.target_context_id,
        // The Part as captured; the agent values it uses, and any it is planned with, by digest.
        part: captured.parts.find((value) => value.id === part.id),
        ...(drafts.length ? { catalogueDrafts: drafts } : {}),
        ...(partSupplier ? { supplierDraft: partSupplier } : {}),
        ...(use
          ? { agentSha256: digestOf({ values: use.values, spec: use.filled?.spec ?? null }) }
          : {}),
        notes: snapshot.notes.filter(
          (value) => value.subject_id === null || value.subject_id === part.id,
        ),
      }
      const partWarnings: ReviewWarningCode[] = []
      if (duplicatesExistingPart(snapshot, context, part)) {
        partWarnings.push('possible_duplicate_part')
      }
      retain(part.id, null, partFacts, partWarnings)
    }
    const lotStock = lotStockDetails(snapshot.stock, lotId, stageInputs.get(lotId)?.stock)
    stockDetails.set(lotId, lotStock)
    const boundDetails = reviewedStockDetails(lotStock.details)
    const added = lotStock.details ? { stock_details: lotStock.details } : {}
    // A supplier part for the existing Part binds its new supplier here, which only its name shows in.
    const chosenSupplier = stageInputs
      .get(lotId)
      ?.changes?.companies.find((item) => item.role === 'supplier')?.company
    const changedSupplier =
      chosenSupplier && 'draft_id' in chosenSupplier
        ? newSupplier(snapshot, chosenSupplier.draft_id)
        : null
    const lotFacts = {
      version: 'manual-lot-review/3',
      captureContext: captureContextRecords(snapshot, lotId),
      stageInputs: stageInputFacts(stageInputs.get(lotId)),
      mediaDigest: mediaDigests.get(lotId) ?? null,
      batchId: snapshot.id,
      title: snapshot.title,
      sourceId: snapshot.source_id,
      targetContextId: snapshot.target_context_id,
      lot,
      effectiveQuantity: quantity,
      effectiveLocation: location,
      // Its presence marks a lot that takes the draft, whose reused location needs no read receipt.
      ...(draftLocation ? { locationDraft: draftLocation.location } : {}),
      // A selected supplier draft is created for every lot's run, so its content binds review.
      supplierDraft: supplier,
      ...(changedSupplier ? { changedSupplier } : {}),
      ...(boundDetails ? { stockDetails: boundDetails } : {}),
      locationSource: locationSourceFact(resolution),
      partDigest: part ? subjects.get(part.id)!.digest.toString('hex') : null,
      notes,
    }
    const lotWarnings: ReviewWarningCode[] = []
    if (!hasSupportingEvidence(snapshot, context, lot, mediaSubjects)) {
      lotWarnings.push('no_supporting_evidence')
    }
    // A lot dismissal binds to the Part's facts, not to the Part's own dismissals.
    const lotDismissalFacts = {
      ...lotFacts,
      partDigest: part ? subjects.get(part.id)!.factDigest.toString('hex') : null,
    }
    retain(
      lotId,
      lotId,
      lotFacts,
      lotWarnings,
      context.predecessors.get(lotId) ?? [],
      lotDismissalFacts,
    )
    if (part?.choice.mode === 'create') {
      const { spec } = part.choice
      const refused = partSpecIssue(snapshot, spec, lotId)
      if (refused) {
        issues.push(refused)
      }
      if (!mappedPartSpec(spec)) {
        if (!createsCatalogue) {
          issues.push(
            issue(
              'catalogue_draft_unplanned',
              'This Part uses a new catalogue record, which this deployment can’t create yet.',
              lotId,
            ),
          )
        }
        // A plan can hold a drafted Part only with every draft it names.
        if (refused || !createsCatalogue) {
          continue
        }
      }
      for (const draft of neededDrafts(spec, snapshot.catalogue_drafts)) {
        useDraft(draft, lotId)
      }
      useSupplier(partSpecSupplierDraftId(spec), lotId)
      const planned = storedPartSpec(spec)
      newParts.set(part.id, planned)
      // Preparation blocks a name cleaning empties, and its effect still needs a label.
      const partLabel = planned.name || spec.name
      if (quantity.mode === 'set' && draftLocation?.parentValid) {
        usedLocationDrafts.set(draftLocation.location.draftId, draftLocation.location)
        effects.push({
          lot_id: lotId,
          lot_label: lot.label,
          part_id: null,
          part_operation_key: logicalEffectKey(part.id, 'create_part'),
          part_label: partLabel,
          quantity: quantity.value,
          location_id: null,
          location_label: draftLocation.label,
          location_operation_key: locationCreateKey(draftLocation.location.draftId),
          contribution_key: lot.contribution_key,
          barcode: contributionBarcode(snapshot.source_id, lot.contribution_key),
          ...added,
        })
      } else if (
        quantity.mode === 'set' &&
        (location.mode === 'set' || location.mode === 'clear')
      ) {
        const ref = location.mode === 'set' ? location.value : null
        const observed = ref
          ? snapshot.observations.find((item) => item.id === ref.observation_id)
          : null
        if (
          ref &&
          (!observed ||
            observed.model !== 'location' ||
            observed.pk !== ref.pk ||
            ref.target_context_id !== snapshot.target_context_id)
        ) {
          issues.push(
            issue(
              'observation_binding_invalid',
              'The location observation is incompatible.',
              lotId,
            ),
          )
        } else {
          effects.push({
            lot_id: lotId,
            lot_label: lot.label,
            part_id: null,
            part_operation_key: logicalEffectKey(part.id, 'create_part'),
            part_label: partLabel,
            quantity: quantity.value,
            location_id: ref?.pk ?? null,
            location_label: observed?.label ?? 'No location',
            contribution_key: lot.contribution_key,
            barcode: contributionBarcode(snapshot.source_id, lot.contribution_key),
            ...added,
          })
        }
      }
    }
    const changes = stageInputs.get(lotId)?.changes
    if (part?.choice.mode === 'set' && changes) {
      useChanges(lotId, changes)
    }
    if (part?.choice.mode === 'set' && quantity.mode === 'set' && draftLocation?.parentValid) {
      const partRef = part.choice.value
      const partObservation = snapshot.observations.find(
        (value) => value.id === partRef.observation_id,
      )
      if (
        !partObservation ||
        partObservation.model !== 'part' ||
        partObservation.pk !== partRef.pk ||
        partObservation.target_context_id !== snapshot.target_context_id ||
        partRef.target_context_id !== snapshot.target_context_id ||
        partRef.model !== 'part'
      ) {
        issues.push(
          issue(
            'observation_binding_invalid',
            'An existing-record choice no longer matches retained target evidence.',
            lotId,
          ),
        )
        continue
      }
      usedLocationDrafts.set(draftLocation.location.draftId, draftLocation.location)
      effects.push({
        lot_id: lotId,
        lot_label: lot.label,
        part_id: partRef.pk,
        part_label: partObservation.label,
        quantity: quantity.value,
        location_id: null,
        location_label: draftLocation.label,
        location_operation_key: locationCreateKey(draftLocation.location.draftId),
        contribution_key: lot.contribution_key,
        barcode: contributionBarcode(snapshot.source_id, lot.contribution_key),
        ...added,
      })
    } else if (
      part?.choice.mode === 'set' &&
      quantity.mode === 'set' &&
      (location.mode === 'set' || location.mode === 'clear')
    ) {
      const partRef = part.choice.value
      const locationRef = location.mode === 'set' ? location.value : null
      const partObservation = snapshot.observations.find(
        (value) => value.id === partRef.observation_id,
      )
      const locationObservation = locationRef
        ? snapshot.observations.find((value) => value.id === locationRef.observation_id)
        : null
      if (
        !partObservation ||
        partObservation.model !== 'part' ||
        partObservation.pk !== partRef.pk ||
        partObservation.target_context_id !== snapshot.target_context_id ||
        partRef.target_context_id !== snapshot.target_context_id ||
        partRef.model !== 'part' ||
        (locationRef &&
          (!locationObservation ||
            locationObservation.model !== 'location' ||
            locationObservation.pk !== locationRef.pk ||
            locationObservation.target_context_id !== snapshot.target_context_id ||
            locationRef.target_context_id !== snapshot.target_context_id ||
            locationRef.model !== 'location'))
      ) {
        issues.push(
          issue(
            'observation_binding_invalid',
            'An existing-record choice no longer matches retained target evidence.',
            lotId,
          ),
        )
        continue
      }
      effects.push({
        lot_id: lotId,
        lot_label: lot.label,
        part_id: partRef.pk,
        part_label: partObservation.label,
        quantity: quantity.value,
        location_id: locationRef?.pk ?? null,
        location_label: locationObservation?.label ?? 'No location',
        contribution_key: lot.contribution_key,
        barcode: contributionBarcode(snapshot.source_id, lot.contribution_key),
        ...added,
      })
    }
  }
  const retainedSubjects = [...subjects.values()].sort((a, b) =>
    a.subjectId.localeCompare(b.subjectId),
  )
  const agentValues = valueSources(
    new Map([
      ...selected.map((lotId) => [lotId, stageInputs.get(lotId)?.sources ?? []] as const),
      ...[...newParts.keys()].map(
        (partId) => [partId, partUses.get(partId)?.filled?.sources ?? []] as const,
      ),
    ]),
  )
  const locations = [...usedLocationDrafts.values()]
  const companies = effects.length
    ? [...(supplier ? [supplier] : []), ...partSuppliers.values()]
    : []
  const bytes = Buffer.from(
    canonical({
      version: 'manual-selection/3',
      batchId: snapshot.id,
      sourceId: snapshot.source_id,
      selected,
      subjects: retainedSubjects.map((value) => ({
        subjectId: value.subjectId,
        digest: value.digest.toString('hex'),
      })),
      // Each lot's digest above already binds its stock details, whose notes can be long.
      effects: effects.map(({ stock_details: _bound, ...effect }) => effect),
      records: { locations, companies },
      ...(agentValues.length ? { agentValues } : {}),
    }),
  )
  return {
    selected,
    partDestinations,
    parts: [...newParts.entries()].map(([subjectId, spec]) => ({ subjectId, spec })),
    locations,
    companies,
    catalogue: [...catalogue.values()],
    effects,
    stockDetails,
    partChanges,
    partFills: new Map(selected.map((lotId) => [lotId, stageInputs.get(lotId)?.fills ?? []])),
    subjects: retainedSubjects,
    issues,
    warnings: [...warnings.values()],
    bytes,
    digest: sha256(bytes),
  }
}

/** Of the retained reviews, only a lot's that takes a new-location draft has this key. */
export function usesLocationDraft(bytes: Buffer) {
  const review: unknown = strictJson(bytes.toString('utf8'))
  if (!review || typeof review !== 'object' || !('facts' in review)) {
    fail('retained_preparation_corrupt', 409)
  }
  const { facts } = review
  if (!facts || typeof facts !== 'object') {
    fail('retained_preparation_corrupt', 409)
  }
  return 'locationDraft' in facts
}

/** Warnings without a current dismissal; they block marking the scope reviewed. */
export function unresolvedWarnings(material: ManualMaterial): ReviewWarning[] {
  return material.warnings.filter((warning) => warning.disposition === null)
}

/** One Match list read's retained receipt, as its validation's read digest covers it. */
export interface MatchReadReceipt {
  id: string
  sequence: number
  intent: string
  outcome: string
  result: string
}
