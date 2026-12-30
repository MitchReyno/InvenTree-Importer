import { targetAgrees } from './match-target.ts'
import { shownSku } from './purchase-order.ts'
import type { CaptureSnapshotDto } from './capture.ts'
import { tagKey } from './capture-primitives.ts'
import {
  defaultLocationDraft,
  resolveLotLocation,
  type LotLocationGroups,
} from './capture-location.ts'
import {
  isDraftReference,
  supplierDraft,
  supplierDraftsInUse,
  type CaptureCatalogueDraftRecordDto,
  type CapturePartSpecDto,
  type DraftReferenceDto,
} from './capture-catalogue.ts'
import type { ConfidenceDto, SourceKindDto } from './value-evidence.ts'
import { citedEntry, recordSources, said as saidOf, type MediaKinds } from './records-sources.ts'
import type { ValueComparison } from './sources-summary.ts'
import type { CatalogueProposalDto, ProcessingSnapshotDto } from './processing.ts'
import type { CategoryCheckDto } from './category-check.ts'
import {
  deployedPartChanges,
  existingPartChanges,
  saysChange,
  type ChangeConfirmation,
  type CompanyPartConfirmation,
} from './records-part-changes.ts'
import { withRounds, type LotPartRounds } from './records-rounds.ts'
import { assessCatalogue, type CatalogueUnsupportedReason } from './catalogue-assessment.ts'
import type { BatchMatchDto } from './match.ts'
import type { ResearchV1Dto } from './processing.ts'
import { foundDatasheet, type FetchedCopies, type LargeVersions } from './datasheet-advice.ts'
import {
  type PartAttachments,
  existingPartFills,
  existingTargets,
  existingPartUnsupported,
  type FillConfirmation,
  inheritsEstimate,
  lotEstimate,
  lotProposedValues,
  parameterReadings,
  usableParameters,
  partProposedValues,
  type ConfirmedValue,
  type CreditedValue,
  proposalsBySubject,
  proposedLocations,
} from './records-proposed.ts'
import { stockRecordView } from './records-stock.ts'
import type { AgentDecisionSettingsDto } from './agents.ts'
import { lotOutcomes, type FieldOutcome } from './value-outcome.ts'
import { acceptedPartSpec, partLeadLot, shownPartSpec } from './lot-fields.ts'
import {
  agentOrigin,
  agentStockFields,
  askedLines,
  estimateUse,
  agentIssues,
  lotAgentUse,
  lotIdentity,
  outcomeFor,
  pairOrigin,
  usedValues,
  leftOutOfConfirmAll,
} from './records-outcomes.ts'
import { keptOutputs, withKeptOutputs } from './records-kept.ts'
import { inInvenTree, madeRecords, type MadeRecord } from './records-made.ts'
import {
  RECORD_TYPES,
  recordScope,
  type BatchRecordDto,
  type BatchRecordsDto,
  type RecordDraftOfferDto,
  type RecordOriginDto,
  type RecordProposedValueDto,
  type RecordRefDto,
} from './records.ts'

type Proposal = ProcessingSnapshotDto['jobs'][number]['proposals'][number]
type Unsupported = NonNullable<BatchRecordDto['unsupported']>[number]
type Reference = { observation_id: string; target_context_id: string; model: string; pk: string }
type Choice = { choice: string; name?: string; reason?: string; reference?: Reference }
type Catalogue = {
  category: Choice | null
  parameters: {
    name: string
    value: string
    template: Reference | null
    category_mapping: Reference | null
  }[]
  manufacturer: { company: Choice; mpn: string } | null
  supplier: {
    company: Choice
    sku: string | null
    price: { amount: string; currency: string } | null
  } | null
  description?: { text: string } | null
}
type Role = 'manufacturer' | 'supplier'

/** Lower-case words of any script, so non-Latin names keep their identity. */
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** True when `inner` appears in `outer` as whole consecutive words. */
const containsWords = (outer: string[], inner: string[]) =>
  inner.length > 0 &&
  outer.some((_, start) => inner.every((word, offset) => outer[start + offset] === word))

type CompanyReference = Omit<Reference, 'model'> & { model: 'company' }

/** A read of a company in a role, and whether it is the batch's latest read of that company. */
type ReadCompany = { reference: CompanyReference; label: string; latest: boolean }

/**
 * An observed company a proposed name probably means, by an explicit rule: the same name, its
 * initials, or one name containing the other. Nothing else counts as likely. The first rule any
 * read fits decides, earlier names included, as in `companiesNamed`: it gives a company only when
 * no other fits and its latest read still does.
 */
function likelyMatch(
  name: string,
  candidates: ReadCompany[],
): { reference: CompanyReference; label: string; why: string } | null {
  const wanted = words(name)
  if (wanted.length === 0) {
    return null
  }
  const rules: [string, (label: string) => boolean][] = [
    ['It has the same name', (label) => words(label).join(' ') === wanted.join(' ')],
    [
      `Its initials are ${name}`,
      (label) =>
        /^[A-Za-z]{2,}$/.test(name) &&
        words(label)
          .map((word) => word[0])
          .join('') === name.toLowerCase(),
    ],
    [
      'One name contains the other',
      (label) => {
        const other = words(label)
        return (
          wanted.join(' ').length >= 3 &&
          other.join(' ').length >= 3 &&
          (containsWords(other, wanted) || containsWords(wanted, other))
        )
      },
    ],
  ]
  for (const [why, matches] of rules) {
    const fits = candidates.filter(({ label }) => matches(label))
    if (fits.length) {
      const found = fits.find(({ latest }) => latest)
      const only = new Set(fits.map(({ reference }) => reference.pk)).size === 1
      return found && only ? { reference: found.reference, label: found.label, why } : null
    }
  }
  return null
}

type Step = Extract<RecordOriginDto, { kind: 'step' }>['step']
type Origin = RecordOriginDto
type Field = BatchRecordDto['fields'][number]

/** The output contract's bound on a Part's missing templates. */
const MAX_REQUIRED_MISSING = 32

const OPERATOR: Origin = { kind: 'operator' }
const ESTIMATE: Origin = { kind: 'estimate', step: 'examine' }

/** Labels joining two values stay within the contract's 256 characters. */
const clip = (text: string) => (text.length > 256 ? `${text.slice(0, 255)}…` : text)

export interface RecordsInput {
  capture: CaptureSnapshotDto
  /** Undefined when Processing is unconfigured or unreadable; origins then read as the operator's. */
  processing: ProcessingSnapshotDto | undefined
  /** The deployment has no Processing, so a new Part's saved spec is all a plan would hold. */
  withoutAgents?: boolean
  lotGroups: LotLocationGroups | null
  /** The batch's Match read: merged identities, decisions and targets. */
  match?: BatchMatchDto
  /** Lots whose current image selection holds a confirmed Part image. */
  partImages?: readonly { lotId: string; versionId: string }[]
  /** The datasheet PDF selected as the Part attachment, by subject. */
  datasheets?: readonly { subjectId: string; versionId: string }[]
  /** Versions InvenTree would refuse for their size. */
  largeVersions?: LargeVersions
  /** The Parts whose attachment is chosen, as a file or as none. */
  partAttachments?: PartAttachments
  /** Copies fetched from Research's datasheet addresses; without media none can be fetched. */
  fetchedCopies?: FetchedCopies
  /** The operator's current key parameter fill confirmations, by lot. */
  fillConfirmations?: readonly FillConfirmation[]
  /**
   * Whether the deployment can apply Part images and gaps fills (`owned-fake-effects/3`). Without
   * it a confirmed one reads as confirmed but not yet applicable, never as one approval applies.
   */
  stageEffects?: boolean
  /**
   * Whether the deployment adds stock with its stock details. Without it each stock item says
   * its saved details are not applied yet.
   */
  stockDetails?: boolean
  /**
   * Whether the deployment can create catalogue records (`/5`). Without it a new category,
   * template, link or manufacturer says this deployment can't create it, and none is offered.
   */
  catalogueCreation?: boolean
  /** The operator's confirmed changes to, and chosen company parts for, lots' existing Parts. */
  changeConfirmations?: readonly ChangeConfirmation[]
  companyParts?: readonly CompanyPartConfirmation[]
  /** What the batch's import rounds did with each lot, and planned for its existing Part. */
  lotRounds?: readonly LotPartRounds[]
  /** The batch's new records that a round made, or may have. */
  madeRecords?: readonly MadeRecord[]
  /**
   * Whether the deployment can change an existing Part (`/5`). Without it a proposed value over one
   * the Part has is not supported yet, and a confirmed change waits.
   */
  existingPartChanges?: boolean
  /** Whether each evidence version is a photo or a document, for counting a value's sources. */
  mediaKinds?: MediaKinds
  /** The operator's decision settings, which decide how a lot's agent values are used. */
  settings: AgentDecisionSettingsDto
}

type Proposed = { proposal: Proposal; step: Step; current: boolean }

/**
 * The PK a spec reference names, for comparing with a proposal's existing record. A draft names
 * none, and its stand-in never equals a PK, so a proposal is never credited with a draft.
 */
function specPk(reference: { pk: string } | { draft_id: string }) {
  return isDraftReference(reference as never) ? 'draft' : (reference as { pk: string }).pk
}

/**
 * A field shows the step of a proposal it still matches: a current one's, else a stale one's, which
 * still gave the value. What a proposal advises about the Part comes from the current ones alone
 * once there are any.
 */
function originsFor(
  spec: CapturePartSpecDto,
  all: readonly Proposed[],
  media: MediaKinds,
  capture: CaptureSnapshotDto,
) {
  const current = all.filter((entry) => entry.current)
  const stale = all.filter((entry) => !entry.current)
  const proposals = current.length ? current : stale
  const each = [...current, ...stale].map((entry) => originsFromOne(spec, entry, media, capture))

  const first = (pick: (origins: ReturnType<typeof originsFromOne>) => Origin) =>
    each.map(pick).find((origin) => origin.kind === 'step') ?? OPERATOR

  /** Templates of the Part's category a proposal about that category found no value for. */
  const requiredMissing = () => {
    const present = new Set(spec.parameters.map((parameter) => specPk(parameter.template)))
    const found = new Map<string, { template_pk: string; name: string; reason: string | null }>()
    for (const entry of proposals) {
      const catalogue = (
        entry.proposal.value as {
          catalogue?: {
            category: { choice: string; reference?: { pk: string } } | null
            required_missing?: { name: string; template: { pk: string }; reason: string }[]
          }
        }
      ).catalogue
      const category = catalogue?.category
      if (category?.choice !== 'existing' || category.reference?.pk !== specPk(spec.category)) {
        continue
      }
      for (const missing of catalogue?.required_missing ?? []) {
        // The record shows as many as a Part can hold parameters; the rest stay on the proposals.
        if (found.size === MAX_REQUIRED_MISSING) {
          break
        }
        if (!present.has(missing.template.pk) && !found.has(missing.template.pk)) {
          found.set(missing.template.pk, {
            template_pk: missing.template.pk,
            name: missing.name,
            reason: missing.reason,
          })
        }
      }
    }
    return [...found.values()]
  }

  type PartCatalogue = {
    category?: {
      choice: string
      reference?: { pk: string }
      reason?: string
      alternative?: { name: string; reason?: string }
    } | null
    not_reused?: { part: Reference; label: string; reason: string }
  }
  const catalogues = proposals
    .map((entry) => (entry.proposal.value as { catalogue?: PartCatalogue }).catalogue)
    .filter((catalogue): catalogue is PartCatalogue => catalogue !== undefined)

  /** The first existing Part a proposal chose not to reuse. */
  const reuse = () => {
    const found = catalogues.find((catalogue) => catalogue.not_reused)?.not_reused
    return found
      ? {
          reference: { ...found.part, model: 'part' as const },
          label: clip(found.label),
          reason: found.reason,
        }
      : undefined
  }

  /** The reasoning of a proposal that chose the category the Part has now. */
  const categoryReason = () => {
    const chosen = catalogues
      .map((catalogue) => catalogue.category)
      .find(
        (category) =>
          category?.choice === 'existing' &&
          category.reference?.pk === specPk(spec.category) &&
          (category.reason || category.alternative),
      )
    return chosen
      ? {
          reason: chosen.reason ?? null,
          alternative: chosen.alternative
            ? { name: clip(chosen.alternative.name), reason: chosen.alternative.reason ?? null }
            : null,
        }
      : undefined
  }

  return {
    category: () => first((origins) => origins.category()),
    description: () => first((origins) => origins.description()),
    parameter: (templatePk: string, value: string) =>
      first((origins) => origins.parameter(templatePk, value)),
    manufacturer: () => first((origins) => origins.manufacturer()),
    requiredMissing,
    reuse,
    categoryReason,
    mpn: () => first((origins) => origins.mpn()),
    supplier: () => first((origins) => origins.supplier()),
    sku: () => first((origins) => origins.sku()),
  }
}

/** Compares a spec's fields with one proposal. */
function originsFromOne(
  spec: CapturePartSpecDto,
  latest: Proposed | undefined,
  media: MediaKinds,
  capture: CaptureSnapshotDto,
) {
  const none = () => OPERATOR

  if (!latest) {
    return {
      category: none,
      description: none,
      parameter: none,
      manufacturer: none,
      mpn: none,
      supplier: none,
      sku: none,
    }
  }
  type Said = {
    source_kind?: SourceKindDto
    confidence?: ConfidenceDto
    sources?: Parameters<typeof citedEntry>[0][]
  }
  type Choice = Said & { choice: string; reference?: { pk: string } }
  type Alternative = Said & { value: string }
  const value = latest.proposal.value as Record<string, unknown> & {
    catalogue?: {
      category: Choice | null
      parameters: (Said & {
        template: { pk: string } | null
        value: string
        alternatives?: Alternative[]
        chosen_because?: string
      })[]
      manufacturer: (Said & { company: Choice; mpn: string; alternatives?: Alternative[] }) | null
      supplier: (Said & { company: Choice; sku: string | null }) | null
      description: (Said & { text: string; alternatives?: Alternative[] }) | null
    }
  }
  const step: Origin = { kind: 'step', step: latest.step, proposal_id: latest.proposal.id }

  /** A value's sources summary, its alternatives set against it. */
  const summary = (
    said: Said,
    shown: string,
    alternatives: readonly Alternative[] = [],
    compare: ValueComparison = 'exact',
  ) =>
    recordSources({
      value: shown,
      compare,
      entries: (said.sources ?? []).map((source) => citedEntry(source, media)),
      alternatives: alternatives.map((other) => ({
        value: other.value,
        text: other.value,
        from: {
          step: step.step,
          proposal_id: step.proposal_id,
          alternative: true,
          ...(other.confidence ? { confidence: other.confidence } : {}),
          sources: (other.sources ?? []).map((source) => citedEntry(source, media)),
        },
      })),
    })

  // A match is credited with what the matched value says about its level and sources.
  const when = (
    matches: boolean,
    said?: Said | null,
    shown = '',
    alternatives?: readonly Alternative[],
    compare?: ValueComparison,
  ): Origin =>
    matches
      ? {
          ...step,
          ...(said?.source_kind ? { source_kind: said.source_kind } : {}),
          ...(said ? saidOf(said.confidence, summary(said, shown, alternatives, compare)) : {}),
        }
      : OPERATOR

  // A company choice carries its own level and sources; the medium falls back to the value's.
  const company = (item: { company: Said } & Said): Said => ({
    ...item.company,
    source_kind: item.company.source_kind ?? item.source_kind,
  })

  const catalogue = value.catalogue

  const existingPk = (item: { choice: string; reference?: { pk: string } } | null | undefined) =>
    item?.choice === 'existing' ? item.reference?.pk : undefined

  return {
    category: () =>
      when(
        existingPk(catalogue?.category) === specPk(spec.category),
        catalogue?.category,
        existingPk(catalogue?.category),
      ),
    description: () =>
      when(
        spec.description !== undefined && catalogue?.description?.text === spec.description,
        catalogue?.description,
        spec.description,
        catalogue?.description?.alternatives,
      ),
    parameter: (templatePk: string, parameterValue: string): Origin => {
      const usable = usableParameters(catalogue as unknown as CatalogueProposalDto, capture)
      // TODO(#1726): one picked from an output's alternatives reads as the operator's.
      const item = parameterReadings(catalogue?.parameters ?? [], usable).find(
        ({ parameter }) =>
          parameter.template?.pk === templatePk && parameter.value === parameterValue,
      )?.parameter
      const matched = when(item !== undefined, item, parameterValue, item?.alternatives)
      if (matched.kind !== 'step' || !item?.alternatives?.length) {
        return matched
      }
      const different = item.alternatives.filter(
        (other, at, all) =>
          other.value !== parameterValue &&
          all.findIndex((earlier) => earlier.value === other.value) === at,
      )
      return {
        ...matched,
        // Each can be used in its place, and a stale output offers nothing.
        ...(latest.current && different.length
          ? {
              alternatives: different.slice(0, 4).map((other) => ({
                value: other.value,
                ...(other.confidence ? { confidence: other.confidence } : {}),
                ...(other.source_kind ? { source_kind: other.source_kind } : {}),
              })),
            }
          : {}),
        ...(item.chosen_because ? { chosen_because: item.chosen_because } : {}),
      }
    },
    manufacturer: () =>
      when(
        spec.manufacturer !== null &&
          existingPk(catalogue?.manufacturer?.company) === specPk(spec.manufacturer.company),
        catalogue?.manufacturer && company(catalogue.manufacturer),
        existingPk(catalogue?.manufacturer?.company),
      ),
    mpn: () =>
      when(
        // An MPN is the proposed one only under the same company.
        spec.manufacturer !== null &&
          catalogue?.manufacturer?.mpn === spec.manufacturer.mpn &&
          existingPk(catalogue.manufacturer.company) === specPk(spec.manufacturer.company),
        catalogue?.manufacturer,
        catalogue?.manufacturer?.mpn,
        catalogue?.manufacturer?.alternatives,
        'part_number',
      ),
    supplier: () =>
      when(
        spec.supplier !== null &&
          existingPk(catalogue?.supplier?.company) === specPk(spec.supplier.company),
        catalogue?.supplier && company(catalogue.supplier),
        existingPk(catalogue?.supplier?.company),
      ),
    sku: () =>
      when(
        spec.supplier !== null &&
          catalogue?.supplier?.sku === spec.supplier.sku &&
          existingPk(catalogue.supplier.company) === specPk(spec.supplier.company),
        catalogue?.supplier,
        catalogue?.supplier?.sku ?? undefined,
      ),
  }
}

/** A field's origin as its proposal gave it, keeping the alternatives that proposal listed. */
function confirmedOrigin(
  origin: Origin,
  found: Pick<ConfirmedValue, 'step' | 'proposal_id' | 'evidence'> | undefined,
): Origin {
  if (!found) {
    return origin
  }
  const listed =
    origin.kind === 'step' && origin.proposal_id === found.proposal_id
      ? {
          ...(origin.alternatives ? { alternatives: origin.alternatives } : {}),
          ...(origin.chosen_because ? { chosen_because: origin.chosen_because } : {}),
        }
      : {}
  return {
    kind: 'step',
    step: found.step,
    proposal_id: found.proposal_id,
    ...found.evidence,
    ...listed,
  }
}

/**
 * A Part's field origins, each value the spec holds as a current stage proposed it showing what
 * its proposed value showed, so confirming a value keeps its level and conflicts.
 */
function confirmedOrigins(
  origins: ReturnType<typeof originsFor>,
  confirmed: readonly ConfirmedValue[],
  /** What the lots' identities gave, current ones first. */
  identity: readonly CreditedValue[],
  isCurrent: (proposalId: string) => boolean,
) {
  const of = (field: ConfirmedValue['field'], templatePk?: string) =>
    confirmed.find((item) => item.field === field && item.template_pk === templatePk)

  const ofIdentity = (field: 'mpn' | 'manufacturer') => {
    const given = confirmedOrigin(origins[field](), of(field))
    const own = identity.find((item) => item.field === field)
    // A current output's credit comes before a stale one's, whichever step it is of.
    return given.kind === 'step' && (isCurrent(given.proposal_id) || !own?.current)
      ? given
      : confirmedOrigin(given, own)
  }

  return {
    ...origins,
    // Only a stage's proposal can make the name or tags anyone's but the operator's.
    name: () => confirmedOrigin(OPERATOR, of('name')),
    tags: () => confirmedOrigin(OPERATOR, of('tag')),
    description: () => confirmedOrigin(origins.description(), of('description')),
    category: () => confirmedOrigin(origins.category(), of('category')),
    parameter: (templatePk: string, value: string) =>
      confirmedOrigin(origins.parameter(templatePk, value), of('parameter', templatePk)),
    mpn: () => ofIdentity('mpn'),
    manufacturer: () => ofIdentity('manufacturer'),
  }
}

/** Whether a value is in `filled` but not in the Part's own spec, so an agent's value fills it. */
function addedTo(own: CapturePartSpecDto, filled: CapturePartSpecDto) {
  const holds = (spec: CapturePartSpecDto, templatePk: string) =>
    spec.parameters.some(
      (item) => !isDraftReference(item.template) && item.template.pk === templatePk,
    )

  return (value: { field: string; template_pk?: string }) => {
    switch (value.field) {
      case 'parameter':
        return (
          value.template_pk !== undefined &&
          !holds(own, value.template_pk) &&
          holds(filled, value.template_pk)
        )
      case 'description':
        return own.description === undefined && filled.description !== undefined
      case 'mpn':
        return !own.manufacturer && Boolean(filled.manufacturer)
      default:
        return false
    }
  }
}

/** The nearest supported choice for each unsupported value, offered with it. */
const NEAREST: Record<CatalogueUnsupportedReason, string> = {
  new_category: 'Choose one of the existing categories.',
  new_parameter_template: 'Use an existing parameter template, or leave the value out.',
  parameter_mapping_missing: 'Map the template to the category in InvenTree, then read it again.',
  parameter_category_incompatible: 'Choose a category this template applies to.',
  category_not_applicable: 'Choose an existing category first.',
  new_manufacturer: 'Use an existing manufacturer company.',
  new_supplier: 'Use an existing supplier, or the new one in this batch’s settings.',
  supplier_sku_missing: 'Enter the supplier’s SKU.',
  supplier_price_unsupported: 'Record the price in InvenTree after approval.',
  company_role_incompatible: 'Choose a company set up for that role.',
  description_unsupported: 'Shorten the description to one line of 250 characters.',
  mapping_observation_invalid: 'Read the record from InvenTree again.',
}

const WHY: Record<CatalogueUnsupportedReason, string> = {
  new_category: 'Creating a category is not supported yet; choose an existing category.',
  new_parameter_template: 'Creating a parameter template is not supported yet.',
  parameter_mapping_missing:
    "Mapping this parameter template to the Part's category is not supported yet.",
  parameter_category_incompatible: "This parameter template does not apply to the Part's category.",
  category_not_applicable: 'This parameter waits for an existing category.',
  new_manufacturer: 'Creating a manufacturer is not supported yet.',
  new_supplier: 'Records doesn’t create suppliers; Capture’s batch settings can add one.',
  supplier_sku_missing: 'A supplier part needs a SKU.',
  supplier_price_unsupported: 'Supplier prices are not supported yet.',
  company_role_incompatible: 'This company is not set up for that role in InvenTree.',
  description_unsupported: 'A description must be one line of at most 250 characters.',
  mapping_observation_invalid:
    'This no longer matches what was read from InvenTree; read it again.',
}

const NOT_SET_UP = 'it isn’t set up to add catalogue records to InvenTree.'

/** The records a draft can create, and what a deployment without `/5` says instead. */
const DRAFTABLE: Partial<
  Record<CatalogueUnsupportedReason, { offer: RecordDraftOfferDto['field']; why: string }>
> = {
  new_category: {
    offer: 'category',
    why: `This deployment can’t create categories: ${NOT_SET_UP}`,
  },
  new_parameter_template: {
    offer: 'parameter',
    why: `This deployment can’t create parameter templates: ${NOT_SET_UP}`,
  },
  parameter_mapping_missing: {
    offer: 'parameter',
    why: `This deployment can’t link a template to a category: ${NOT_SET_UP}`,
  },
  new_manufacturer: {
    offer: 'manufacturer',
    why: `This deployment can’t create manufacturers: ${NOT_SET_UP}`,
  },
}

/** Why a value can't be applied as it stands, as this deployment's capability says. */
function whyUnsupported(reason: CatalogueUnsupportedReason, catalogueCreation: boolean) {
  const draftable = DRAFTABLE[reason]
  if (!draftable) {
    return WHY[reason]
  }
  return catalogueCreation ? DRAFT_NEEDS_PART[reason]! : draftable.why
}

/** With `/5`, a draft is offered on a Part being created; a Part without a spec can't take one. */
const DRAFT_NEEDS_PART: Partial<Record<CatalogueUnsupportedReason, string>> = {
  new_category: 'Start the Part in an existing category, then create this one as a draft.',
  new_parameter_template: 'Start the Part first, then create this template as a draft.',
  parameter_mapping_missing: 'Start the Part first, then link this template as a draft.',
  new_manufacturer: 'Start the Part first, then create this manufacturer as a draft.',
}

/** One unsupported catalogue value as Records shows it, with its reason. */
function unsupportedValue(
  catalogue: Catalogue,
  path: string,
  reason: CatalogueUnsupportedReason,
  label: (observationId: string, fallback: string) => string,
  catalogueCreation = false,
): Unsupported | null {
  const choiceText = (choice: Choice, fallback: string) =>
    choice.choice === 'proposed_new'
      ? (choice.name ?? fallback)
      : choice.reference
        ? label(choice.reference.observation_id, fallback)
        : fallback

  const because = (choice: Choice | undefined) =>
    choice?.choice === 'proposed_new' ? choice.reason?.slice(0, 512) || null : null

  const why = whyUnsupported(reason, catalogueCreation)
  const nearest = NEAREST[reason]
  if (path === 'category' && catalogue.category) {
    return {
      field: 'category',
      value: clip(choiceText(catalogue.category, 'Category')),
      why,
      nearest,
      reason: because(catalogue.category),
    }
  }
  if (path.startsWith('parameters.')) {
    const parameter = catalogue.parameters[Number(path.slice('parameters.'.length))]
    return parameter
      ? {
          field: 'parameter',
          value: clip(`${parameter.name}: ${parameter.value}`),
          why,
          nearest,
          reason: null,
        }
      : null
  }
  if (path === 'supplier.price' && catalogue.supplier?.price) {
    const { amount, currency } = catalogue.supplier.price
    return { field: 'supplier', value: clip(`${amount} ${currency}`), why, reason: null, nearest }
  }
  if (path === 'manufacturer' || path === 'supplier') {
    const entry = catalogue[path]
    if (!entry) {
      return null
    }
    const number = 'mpn' in entry ? entry.mpn : entry.sku
    const name = choiceText(entry.company, path === 'manufacturer' ? 'Manufacturer' : 'Supplier')
    return {
      field: path,
      value: clip(number ? `${name} · ${number}` : name),
      why,
      nearest,
      reason: because(entry.company),
    }
  }
  if (path === 'description' && catalogue.description) {
    return {
      field: 'description',
      value: clip(catalogue.description.text),
      why,
      reason: null,
      nearest,
    }
  }
  return null
}

type Drafts = ReadonlyMap<string, CaptureCatalogueDraftRecordDto>
type SpecReference = { observation_id: string; pk: string } | DraftReferenceDto

/** The type each draft is listed under in Records. */
export const DRAFT_RECORD_TYPES: Record<DraftReferenceDto['kind'], BatchRecordDto['type']> = {
  category: 'category',
  manufacturer: 'company',
  company: 'company',
  parameter_template: 'parameter_template',
  // A link is listed with the templates, as Records has no type of its own for it.
  category_parameter: 'parameter_template',
}

type Made = ReturnType<typeof madeRecords>

/** The draft a record is, and that this deployment can't create a catalogue one. */
function draftFields(
  draft: DraftReferenceDto | undefined,
  catalogueCreation: boolean,
): Pick<BatchRecordDto, 'catalogue_draft' | 'supplier_draft' | 'catalogue_unapplied'> {
  if (!draft) {
    return {}
  }
  if (draft.kind === 'company') {
    return { supplier_draft: { draft_id: draft.draft_id } }
  }
  return { catalogue_draft: draft, ...(catalogueCreation ? {} : { catalogue_unapplied: true }) }
}

/** Mapped records already exist; a draft may; tags apply to the Parts the batch creates. */
function sharedState(
  value: { draft?: DraftReferenceDto; type: BatchRecordDto['type'] },
  made: Made,
): Pick<BatchRecordDto, 'state' | 'made_by'> {
  if (value.draft) {
    return made.read({ kind: 'draft', subject_id: value.draft.draft_id })
  }
  return { state: value.type === 'tag' ? 'update' : 'exists' }
}

const DRAFT_KEY_PREFIXES: Partial<Record<DraftReferenceDto['kind'], string>> = {
  manufacturer: 'company:manufacturer',
  company: 'company:supplier',
}

/** A draft's record key: by kind, so a draft never collides with an existing record's key. */
function draftRecordKey(reference: DraftReferenceDto) {
  return `${DRAFT_KEY_PREFIXES[reference.kind] ?? reference.kind}:draft:${reference.draft_id}`
}

function draftName(drafts: Drafts, draftId: string) {
  const draft = drafts.get(draftId)
  return draft && draft.kind !== 'category_parameter' ? draft.value.name : undefined
}

/**
 * A draft as Records names it: its name, or a link's template in its category, marked new until a
 * round has made it.
 */
function catalogueDraftLabel(
  drafts: Drafts,
  made: Made,
  draftId: string,
  label: (observationId: string, fallback: string) => string,
): string {
  const draft = drafts.get(draftId)
  if (!draft) {
    return 'Missing draft'
  }
  const exists = made.has({ kind: 'draft', subject_id: draftId })
  if (draft.kind !== 'category_parameter') {
    return clip(exists ? draft.value.name : `${draft.value.name} (new)`)
  }

  const name = (reference: SpecReference) =>
    isDraftReference(reference)
      ? (draftName(drafts, reference.draft_id) ?? 'Missing draft')
      : label(reference.observation_id, reference.pk)

  const link = `${name(draft.value.template)} in ${name(draft.value.category)}`
  return clip(exists ? link : `${link} (new link)`)
}

function companyDecisionDetail(
  role: 'manufacturer' | 'supplier',
  name: string,
  catalogueCreation: boolean,
) {
  if (role === 'supplier') {
    return 'Use an existing company, or a new supplier added in Capture’s batch settings.'
  }
  if (catalogueCreation) {
    return clip(`Use an existing company, pick another, or create ${name} as a new manufacturer.`)
  }
  return `This deployment can’t create manufacturers: ${NOT_SET_UP} Use an existing company or pick another.`
}

/**
 * The draft Review offers for an unsupported value on a Part being created, `drafted` when the
 * Part already uses a draft for it, or null when no draft fits the value.
 */
function draftOffer(
  catalogue: Catalogue,
  item: { path: string; reason: CatalogueUnsupportedReason },
  spec: CapturePartSpecDto,
  drafts: Drafts,
): RecordDraftOfferDto | 'drafted' | null {
  const offer = DRAFTABLE[item.reason]?.offer

  const usedName = (reference: SpecReference) =>
    isDraftReference(reference) ? draftName(drafts, reference.draft_id) : undefined

  if (offer === 'category' && catalogue.category?.choice === 'proposed_new') {
    const name = clip(catalogue.category.name ?? 'Category')
    if (usedName(spec.category) === name) {
      return 'drafted'
    }
    return { field: 'category', name, reason: proposedReason(catalogue.category) }
  }
  const manufacturer = catalogue.manufacturer
  if (offer === 'manufacturer' && manufacturer?.company.choice === 'proposed_new') {
    const name = clip(manufacturer.company.name ?? 'Manufacturer')
    if (spec.manufacturer && usedName(spec.manufacturer.company) === name) {
      return 'drafted'
    }
    return {
      field: 'manufacturer',
      name,
      reason: proposedReason(manufacturer.company),
      number: clip(manufacturer.mpn),
    }
  }
  if (offer === 'parameter' && item.path.startsWith('parameters.')) {
    const parameter = catalogue.parameters[Number(item.path.slice('parameters.'.length))]
    if (!parameter) {
      return null
    }
    const name = clip(parameter.name)
    const template = parameter.template
    const taken = spec.parameters.some((existing) =>
      template
        ? specPk(existing.template) === template.pk
        : usedName(existing.template)?.toUpperCase() === name.toUpperCase(),
    )
    if (taken) {
      return 'drafted'
    }
    return {
      field: 'parameter',
      name,
      reason: null,
      value: clip(parameter.value),
      ...(template ? { template: template as RecordDraftOfferDto['template'] } : {}),
    }
  }
  return null
}

function proposedReason(choice: { choice: string; reason?: string }) {
  return choice.choice === 'proposed_new' ? choice.reason?.slice(0, 512) || null : null
}

/** Every record the batch touches, from capture state. Proposed-new values arrive with task 14. */
export function projectRecords({
  capture,
  processing,
  withoutAgents = false,
  lotGroups,
  match,
  partImages = [],
  datasheets: chosenDatasheets = [],
  largeVersions = new Map(),
  partAttachments = new Map(),
  fetchedCopies,
  fillConfirmations = [],
  stageEffects = false,
  stockDetails = false,
  catalogueCreation = false,
  changeConfirmations = [],
  companyParts = [],
  lotRounds = [],
  madeRecords: roundRecords = [],
  existingPartChanges: changesDeployed = false,
  mediaKinds = new Map(),
  settings,
}: RecordsInput): BatchRecordsDto {
  const label = (observationId: string, fallback: string) =>
    capture.observations.find((item) => item.id === observationId)?.label ?? fallback

  const drafts = new Map(capture.catalogue_drafts.map((draft) => [draft.draft_id, draft]))

  const made = madeRecords(roundRecords)

  const draftLabel = ({ draft_id: draftId, kind }: DraftReferenceDto) => {
    if (kind !== 'company') {
      return catalogueDraftLabel(drafts, made, draftId, label)
    }
    const name = supplierDraft(capture, draftId)?.value.name
    const exists = made.has({ kind: 'draft', subject_id: draftId })
    return name === undefined ? 'Missing draft' : clip(exists ? name : `${name} (new)`)
  }

  /** A spec reference's label: an observed record's, or a draft's. */
  const referenceLabel = (reference: SpecReference, fallback: string) =>
    isDraftReference(reference) ? draftLabel(reference) : label(reference.observation_id, fallback)

  // Retired and excluded lots add nothing to the target.
  const activeLots = capture.lots.filter((lot) => !lot.retired && !lot.excluded)
  // A Part only excluded lots use adds nothing either; one no lot uses yet is still listed.
  const parts = capture.parts.filter((part) => {
    const using = capture.lots.filter((lot) => !lot.retired && lot.part_subject_id === part.id)
    return using.length === 0 || using.some((lot) => !lot.excluded)
  })

  const lotsOf = (partIds: readonly string[]) =>
    activeLots
      .filter((lot) => lot.part_subject_id !== null && partIds.includes(lot.part_subject_id))
      .map((lot) => lot.id)

  const datasheets = new Map(chosenDatasheets.map((item) => [item.subjectId, item.versionId]))
  const proposals = proposalsBySubject(processing)
  const records: BatchRecordDto[] = []

  const matchLotsOf = (partId: string) =>
    (match?.lots ?? []).filter((item) => lotsOf([partId]).includes(item.lot_id))

  // Distinct Capture Part subjects can map to the same remote Part. Its image is shared.
  const imageVersions = new Map<string, string[]>()
  const matchTargets = new Map(
    existingTargets(match?.lots ?? []).map((item) => [item.lot.lot_id, item.target.part_pk]),
  )
  const mappedParts = new Map(
    parts.flatMap((part) =>
      part.choice.mode === 'set' ? [[part.id, part.choice.value.pk] as const] : [],
    ),
  )
  const lotParts = new Map(activeLots.map((lot) => [lot.id, lot.part_subject_id]))
  for (const image of partImages) {
    const pk = matchTargets.get(image.lotId)
    if (pk && mappedParts.get(lotParts.get(image.lotId) ?? '') === pk) {
      imageVersions.set(pk, [...(imageVersions.get(pk) ?? []), image.versionId])
    }
  }

  const currentOf = (subjects: readonly string[]) =>
    subjects
      .flatMap((subject) => proposals.get(subject) ?? [])
      .find(
        (entry) =>
          entry.current &&
          (entry.proposal.value as { schema_version: string }).schema_version === 'research/1',
      )

  /** A current research/1 about the Part or one of its lots, the Part's first. */
  const currentResearch = (partId: string) => currentOf([partId, ...lotsOf([partId])])

  /** A lot's current research/1: about the lot itself, else about its Part. */
  const lotResearch = (lotId: string, partId: string) => {
    const entry = currentOf([lotId, partId])
    return entry
      ? { id: entry.proposal.id, value: entry.proposal.value as ResearchV1Dto }
      : undefined
  }

  /** What these lots' own Research found for their Part's datasheet. The server fetches only a lot's own address. */
  const foundFor = (lotIds: readonly string[]) =>
    foundDatasheet(
      lotIds,
      (lotId) => (currentOf([lotId])?.proposal.value as ResearchV1Dto | undefined)?.datasheet,
      { copies: fetchedCopies ?? new Map(), large: largeVersions, kinds: mediaKinds },
    )

  /** Fetch PDF for a Part record whose lots have only a datasheet address, until one is chosen or declined. */
  const fetchOf = (partId: string | null, lotIds: readonly string[]) => {
    const chosen = [partId, ...lotIds].some(
      (subject) => subject !== null && datasheets.has(subject),
    )
    if (!fetchedCopies || chosen || (partId && partAttachments.get(partId) === 'declined')) {
      return {}
    }

    const found = foundFor(lotIds)
    return found?.kind === 'address' ? { datasheet_fetch: found.fetch } : {}
  }

  const outcomeCache = new Map<string, FieldOutcome[]>()

  const outcomesOf = (lotId: string) => {
    let found = outcomeCache.get(lotId)
    if (!found) {
      found =
        match && processing
          ? lotOutcomes(
              { capture, processing, match, fillConfirmations, mediaKinds },
              lotId,
              settings,
            )
          : []
      outcomeCache.set(lotId, found)
    }
    return found
  }

  /** A Part's outcomes: its first active lot's, or for an agent lot with no Part, the lot's own. */
  const partOutcomes = (partId: string) => {
    const lead = partLeadLot(capture, partId) ?? partId
    return capture.lots.some((lot) => lot.id === lead) ? outcomesOf(lead) : []
  }

  const proposedFor = (
    part: (typeof parts)[number],
    /** Whether an accepted value already fills its field, so there is nothing to confirm. */
    fills: (candidate: { field: string; template_pk?: string }) => boolean = () => false,
  ) =>
    partProposedValues({
      media: mediaKinds,
      part,
      subjects: [part.id, ...lotsOf([part.id])],
      proposals,
      matchLots: matchLotsOf(part.id),
      capture,
      label,
      leftOut: (candidate) =>
        leftOutOfConfirmAll(partOutcomes(part.id), candidate, fills(candidate)),
      claimed: made.claimed({ kind: 'part', subject_id: part.id }),
    })

  /**
   * Each created Part's spec with the accepted agent values it lacks, as the plan holds it
   * (design D9). Every record a Part needs is read from this, not from its captured spec.
   */
  const specs = new Map<string, CapturePartSpecDto>()
  /** The same with provisional values too, which show in their own fields marked unconfirmed. */
  const shownSpecs = new Map<string, CapturePartSpecDto>()
  for (const part of parts) {
    if (part.choice.mode !== 'create') {
      continue
    }
    const own = part.choice.spec
    const lead = partLeadLot(capture, part.id)
    // TODO(#1567): without them, a value only an agent gave has no record, even one a round made.
    if (!lead || !match || !processing) {
      specs.set(part.id, own)
      shownSpecs.set(part.id, own)
      continue
    }
    const input = { capture, processing, match, fillConfirmations, mediaKinds }
    specs.set(part.id, acceptedPartSpec(input, lead, outcomesOf(lead))?.spec ?? own)
    shownSpecs.set(part.id, shownPartSpec(input, lead, outcomesOf(lead)) ?? own)
  }

  /** Values proposed for a Part being created, or for one with no spec yet. */
  const proposedOf = (
    part: (typeof parts)[number],
    { values: proposed, confirmAll } = proposedFor(part),
    fills: (value: RecordProposedValueDto) => boolean = () => false,
  ) => {
    const values = usedValues(partOutcomes(part.id), proposed, fills)
    return {
      ...(values.length ? { proposed_values: values.slice(0, 64) } : {}),
      ...(confirmAll ? { confirm_all: confirmAll } : {}),
    }
  }

  /**
   * An existing Part a decision adds stock to or fills: its target and what can be added.
   * Only decisions for the Part Capture maps the record to count, so a Match read taken apart
   * from the capture read can't put another Part's decision on it.
   */
  const existingOf = (part: (typeof parts)[number], mappedPk: string) => {
    // Capture maps the record to an existing Part, so that is where the lots' stock goes.
    const targets = existingTargets(matchLotsOf(part.id)).filter((item) =>
      targetAgrees(
        { kind: 'existing', pk: item.target.part_pk },
        { kind: 'existing', pk: mappedPk },
      ),
    )
    const found = targets[0]
    if (!found) {
      return {}
    }
    const entry = currentResearch(part.id)
    const targetLots = targets.map((target) => target.lot.lot_id)
    // Every lot deciding for the Part adds its fills; they are grouped at the Part.
    const fills = existingPartFills(
      targets,
      part.id,
      (lotId) => lotResearch(lotId, part.id),
      {
        imageVersions: imageVersions.get(mappedPk) ?? [],
        datasheets,
        large: largeVersions,
        found: foundFor(lotsOf([part.id])),
        attachment: partAttachments.get(part.id),
        fills: fillConfirmations,
        stageEffects,
      },
      mediaKinds,
      capture,
    )
    const { changes, unsupported: unchanged } = deployedPartChanges(
      targets.flatMap((target) =>
        existingPartChanges(target, {
          research: lotResearch(target.lot.lot_id, part.id),
          confirmed: changeConfirmations,
          chosen: companyParts,
          media: mediaKinds,
          capture,
          companyName: (company) => referenceLabel(company, 'Company'),
        }),
      ),
      changesDeployed,
    )
    const unsupported = [
      ...existingPartUnsupported(
        entry?.proposal.value as ResearchV1Dto | undefined,
        found.target.name,
        changesDeployed,
      ),
      ...unchanged,
    ].slice(0, 40)
    // A chosen manufacturer part takes the datasheet too, whatever the Part itself lacks.
    const datasheetLots = fills.some((fill) => fill.kind === 'datasheet')
      ? lotsOf([part.id])
      : targetLots.filter((lotId) =>
          companyParts.some(
            (choice) =>
              choice.lot_id === lotId &&
              choice.role === 'manufacturer' &&
              choice.part_pk === found.target.part_pk,
          ),
        )
    return {
      match_target: {
        decision: found.decision,
        ...found.target,
        lot_ids: targetLots,
      },
      ...fetchOf(part.id, datasheetLots),
      ...(fills.length ? { fills: withRounds(fills, targets, lotRounds) } : {}),
      ...(changes.length ? { part_changes: withRounds(changes, targets, lotRounds) } : {}),
      ...(changesDeployed ? {} : { part_changes_unapplied: true as const }),
      ...(unsupported.length ? { unsupported } : {}),
    }
  }

  const approvedLots = new Set(lotRounds.flatMap((lot) => (lot.approved ? [lot.lot_id] : [])))

  const field = (name: string, value: string | null, origin: Origin): Field => ({
    name,
    value: value === null ? null : value.slice(0, 512),
    origin,
  })

  const record = (
    value: Omit<BatchRecordDto, 'fields' | 'decision' | 'lot_ids'> &
      Partial<Pick<BatchRecordDto, 'fields' | 'decision' | 'lot_ids'>>,
  ) =>
    records.push({
      fields: [],
      decision: null,
      lot_ids: lotsOf(value.part_ids),
      ...value,
    })

  // Shared records: one per category, company role and template, listing every Part using it.
  const shared = new Map<
    string,
    {
      type: BatchRecordDto['type']
      label: string
      target: BatchRecordDto['target']
      mapped: BatchRecordDto['mapped']
      draft?: DraftReferenceDto
      parts: string[]
    }
  >()

  const share = (
    key: string,
    type: BatchRecordDto['type'],
    recordLabel: string,
    target: BatchRecordDto['target'],
    partId: string | null,
    mapped?: BatchRecordDto['mapped'],
    draft?: DraftReferenceDto,
  ) => {
    const current = shared.get(key) ?? {
      type,
      label: recordLabel,
      target,
      mapped,
      draft,
      parts: [],
    }
    if (partId !== null && !current.parts.includes(partId)) {
      current.parts.push(partId)
    }
    shared.set(key, current)
  }

  /** A draft's shared record: categories, manufacturers and templates by kind; links as templates. */
  const shareDraft = (reference: DraftReferenceDto, partId: string | null) => {
    share(
      draftRecordKey(reference),
      DRAFT_RECORD_TYPES[reference.kind],
      draftLabel(reference),
      null,
      partId,
      undefined,
      reference,
    )
  }

  // Every active draft is listed, used or not, so the operator can edit or retire it.
  for (const draft of drafts.values()) {
    shareDraft({ draft_id: draft.draft_id, kind: draft.kind }, null)
  }
  const forExistingParts = companyParts.flatMap(({ choice: { company } }) =>
    company && isDraftReference(company) ? [company.draft_id] : [],
  )
  for (const { draft_id } of supplierDraftsInUse(capture, forExistingParts)) {
    shareDraft({ draft_id, kind: 'company' }, null)
  }

  // An edit of a shared record rewrites captured specs, so one that only accepted agent values use
  // has no target: the value is replaced on its own Part.
  const editable = (target: RecordRefDto) =>
    recordScope(capture, target).partIds.length ? target : null

  for (const [id, spec] of specs) {
    const category = spec.category
    if (isDraftReference(category)) {
      shareDraft(category, id)
    } else {
      share(
        `category:${category.pk}`,
        'category',
        label(category.observation_id, `Category ${category.pk}`),
        null,
        id,
        { model: 'category', pk: category.pk },
      )
    }
    for (const role of ['manufacturer', 'supplier'] as const) {
      const company = spec[role]?.company
      if (!company) {
        continue
      }
      if (isDraftReference(company)) {
        shareDraft(company, id)
        continue
      }
      share(
        `company:${role}:${company.pk}`,
        'company',
        label(company.observation_id, `Company ${company.pk}`),
        editable({ kind: 'company', role, pk: company.pk }),
        id,
        { model: 'company', pk: company.pk },
      )
    }
    for (const parameter of spec.parameters) {
      const template = parameter.template
      if (isDraftReference(parameter.category_mapping)) {
        shareDraft(parameter.category_mapping, id)
      }
      if (isDraftReference(template)) {
        shareDraft(template, id)
        continue
      }
      share(
        `parameter_template:${template.pk}`,
        'parameter_template',
        label(template.observation_id, `Template ${template.pk}`),
        editable({ kind: 'parameter_template', pk: template.pk }),
        id,
        { model: 'parameter_template', pk: template.pk },
      )
    }
    for (const tag of spec.tags) {
      share(`tag:${tagKey(tag)}`, 'tag', tag, null, id)
    }
  }
  for (const [key, value] of shared) {
    record({
      key,
      type: value.type,
      label: value.label,
      ...sharedState(value, made),
      target: value.target,
      part_ids: value.parts,
      ...(value.mapped ? { mapped: value.mapped } : {}),
      ...draftFields(value.draft, catalogueCreation),
    })
  }

  for (const part of parts) {
    if (part.choice.mode === 'create') {
      const own = part.choice.spec
      const spec = shownSpecs.get(part.id) ?? own
      const shownPart = { spec, complete: true }

      // Confirm all still writes a provisional value, so only an accepted one counts as filling.
      const accepted = addedTo(own, specs.get(part.id) ?? own)
      const added = addedTo(own, spec)

      /** The origin of a value the spec may hold only as the agent's. */
      const usedOrigin = (
        value: { field: string; template_pk?: string },
        given: RecordOriginDto,
      ) => (added(value) ? agentOrigin(given, outcomeFor(partOutcomes(part.id), value)) : given)

      const pairShown = (given: RecordOriginDto, field: 'mpn' | 'manufacturer') =>
        added({ field: 'mpn' }) ? pairOrigin(given, partOutcomes(part.id), field) : given

      const proposed = proposedFor(part, accepted)
      // Who gave each value is read from the spec that holds them, the agent's too.
      const { confirmed = [], identity = [] } =
        spec === own ? proposed : proposedFor({ ...part, choice: { ...part.choice, spec } })
      // A lot's proposal can give its Part's values, so those count too.
      const retained = [part.id, ...lotsOf([part.id])].flatMap(
        (subject) => proposals.get(subject) ?? [],
      )
      const origin = confirmedOrigins(
        originsFor(spec, retained, mediaKinds, capture),
        confirmed,
        identity,
        (id) => retained.some(({ current, proposal }) => current && proposal.id === id),
      )
      record({
        key: `part:${part.id}`,
        type: 'part',
        label: spec.name,
        ...made.read(
          { kind: 'part', subject_id: part.id },
          {
            spec: specs.get(part.id) ?? own,
            complete:
              withoutAgents || Boolean(match && processing && partLeadLot(capture, part.id)),
          },
        ),
        target: { kind: 'part', part_subject_id: part.id },
        part_ids: [part.id],
        fields: [
          field('name', spec.name, origin.name()),
          field(
            'description',
            spec.description ?? null,
            usedOrigin({ field: 'description' }, origin.description()),
          ),
          field(
            'category',
            referenceLabel(spec.category, specPk(spec.category)),
            origin.category(),
          ),
          field('tags', spec.tags.length ? spec.tags.join(', ') : null, origin.tags()),
        ],
        ...(origin.requiredMissing().length ? { required_missing: origin.requiredMissing() } : {}),
        ...(origin.reuse() ? { reuse: origin.reuse() } : {}),
        ...(origin.categoryReason() ? { category_reason: origin.categoryReason() } : {}),
        ...proposedOf(part, proposed, accepted),
        ...fetchOf(part.id, lotsOf([part.id])),
      })
      if (spec.manufacturer) {
        record({
          key: `manufacturer_part:${part.id}`,
          type: 'manufacturer_part',
          label: clip(`${spec.manufacturer.mpn} · ${spec.name}`),
          ...made.read({ kind: 'manufacturer_part', subject_id: part.id }, shownPart),
          target: { kind: 'manufacturer_part', part_subject_id: part.id },
          part_ids: [part.id],
          fields: [
            field(
              'company',
              referenceLabel(spec.manufacturer.company, specPk(spec.manufacturer.company)),
              pairShown(origin.manufacturer(), 'manufacturer'),
            ),
            field('mpn', spec.manufacturer.mpn, pairShown(origin.mpn(), 'mpn')),
          ],
        })
      }
      if (spec.supplier) {
        record({
          key: `supplier_part:${part.id}`,
          type: 'supplier_part',
          label: clip(`${shownSku(spec.supplier.sku)} · ${spec.name}`),
          ...made.read({ kind: 'supplier_part', subject_id: part.id }, shownPart),
          target: { kind: 'supplier_part', part_subject_id: part.id },
          part_ids: [part.id],
          fields: [
            field(
              'company',
              referenceLabel(spec.supplier.company, specPk(spec.supplier.company)),
              origin.supplier(),
            ),
            field('sku', spec.supplier.sku, origin.sku()),
          ],
        })
      }
      for (const parameter of spec.parameters) {
        const template = parameter.template
        const templateLabel = referenceLabel(template, specPk(template))
        const shown = clip(`${templateLabel}: ${parameter.value}`)
        if (isDraftReference(template)) {
          // A draft template's parameter has its own key, so existing keys are unchanged.
          record({
            key: `parameter:${part.id}:draft:${template.draft_id}`,
            type: 'parameter',
            label: shown,
            ...made.read(
              { kind: 'parameter', subject_id: part.id, template: template.draft_id },
              shownPart,
            ),
            target: {
              kind: 'parameter',
              part_subject_id: part.id,
              template_draft_id: template.draft_id,
            },
            part_ids: [part.id],
            fields: [field('value', parameter.value, OPERATOR)],
          })
          continue
        }
        record({
          key: `parameter:${part.id}:${template.pk}`,
          type: 'parameter',
          label: shown,
          ...made.read(
            { kind: 'parameter', subject_id: part.id, template: template.pk },
            shownPart,
          ),
          target: { kind: 'parameter', part_subject_id: part.id, template_pk: template.pk },
          part_ids: [part.id],
          fields: [
            field(
              'value',
              parameter.value,
              usedOrigin(
                { field: 'parameter', template_pk: template.pk },
                origin.parameter(template.pk, parameter.value),
              ),
            ),
          ],
        })
      }
    } else if (part.choice.mode === 'set') {
      record({
        key: `part:${part.id}`,
        type: 'part',
        label: label(part.choice.value.observation_id, part.label),
        state: 'exists',
        target: null,
        part_ids: [part.id],
        mapped: { model: 'part', pk: part.choice.value.pk },
        ...existingOf(part, part.choice.value.pk),
      })
    } else {
      // Unset, unknown or cleared: no Part is chosen yet.
      record({
        key: `part:${part.id}`,
        type: 'part',
        label: part.label,
        state: 'choose',
        target: null,
        part_ids: [part.id],
        decision: {
          code: 'part_choice_required',
          detail: 'Choose an existing Part or start a new one.',
        },
        ...proposedOf(part),
        ...fetchOf(part.id, lotsOf([part.id])),
      })
    }
  }

  // An agent-made lot with no Part yet: its stages' values propose one, which Confirm all starts.
  for (const lot of activeLots) {
    if (lot.origin !== 'agent' || lot.part_subject_id !== null) {
      continue
    }
    const draft = {
      id: lot.id,
      label: lot.label,
      revision: '0',
      choice: { mode: 'unset' as const },
    }
    const lotOutcomes = outcomesOf(lot.id)
    const { values: proposed, confirmAll } = partProposedValues({
      media: mediaKinds,
      part: draft as (typeof parts)[number],
      startFor: [lot.id],
      subjects: [lot.id],
      proposals,
      matchLots: (match?.lots ?? []).filter((item) => item.lot_id === lot.id),
      capture,
      label,
      // A held value stays proposed, but Confirm all starts the Part without it (design D9).
      leftOut: (candidate) => leftOutOfConfirmAll(lotOutcomes, candidate, false),
    })
    // Nothing fills an unstarted Part's fields: starting its spec is the operator's write.
    const values = usedValues(lotOutcomes, proposed, () => false)
    if (!values.length) {
      continue
    }
    const named = values.find((value) => value.field === 'name')
    record({
      key: `part:proposed:${lot.id}`,
      type: 'part',
      label: clip(named?.value ?? lot.label),
      state: 'choose',
      target: null,
      part_ids: [],
      lot_ids: [lot.id],
      decision: {
        code: 'part_choice_required',
        detail: 'Confirm the proposed Part, or choose another in Review.',
      },
      proposed_values: values.slice(0, 64),
      ...(confirmAll ? { confirm_all: confirmAll } : {}),
      ...fetchOf(null, [lot.id]),
    })
  }

  // Catalogue proposals: values the executor cannot create are shown, never written into a spec.
  // One catalogue per Part: a current proposal's, about the Part itself before one of its lots, the
  // newest first. A stale one offers nothing.
  type ProposedCatalogue = { catalogue: Catalogue; check: CategoryCheckDto | undefined }

  const catalogueOf = (subjects: string[]) => {
    return subjects
      .flatMap((subject) => proposals.get(subject) ?? [])
      .filter((entry) => entry.current)
      .map((entry) => ({
        catalogue: (entry.proposal.value as { catalogue?: Catalogue }).catalogue,
        check: entry.proposal.category_check,
      }))
      .find((entry): entry is ProposedCatalogue => Boolean(entry.catalogue))
  }

  const latestReads = new Map(
    capture.observations.flatMap((item) => (item.model === 'company' ? [[item.pk, item.id]] : [])),
  )

  const observedCompanies = (role: Role): ReadCompany[] =>
    capture.observations.flatMap((item) =>
      item.model === 'company' &&
      (item.mapping as { manufacturer?: boolean; supplier?: boolean } | undefined)?.[role]
        ? [
            {
              reference: {
                observation_id: item.id,
                target_context_id: item.target_context_id,
                model: 'company' as const,
                pk: item.pk,
              },
              label: item.label,
              latest: latestReads.get(item.pk) === item.id,
            },
          ]
        : [],
    )

  for (const part of parts) {
    const proposed = catalogueOf([part.id, ...lotsOf([part.id])])
    if (!proposed) {
      continue
    }
    const { catalogue, check } = proposed

    const checked = (field: string) =>
      field === 'category' && check ? { category_check: check } : {}

    const spec = specs.get(part.id) ?? null

    // A proposed-new company becomes its own decision record only on a Part being created that
    // has no company in that role; anywhere else it is listed as not supported.
    const decides = (role: Role) => {
      const entry = catalogue[role]
      return Boolean(
        spec && entry?.company.choice === 'proposed_new' && entry.company.name && !spec[role],
      )
    }

    const unsupported: Unsupported[] = []
    const offers: RecordDraftOfferDto[] = []
    // BI-006's shared catalogue rule, so every value that cannot enter a spec is shown.
    const assessment = assessCatalogue(
      catalogue as unknown as CatalogueProposalDto,
      capture.target_context_id,
      capture.observations,
    )

    const parameterAt = (path: string) =>
      path.startsWith('parameters.')
        ? catalogue.parameters[Number(path.slice('parameters.'.length))]
        : undefined

    // A template with a reading the Part can take shows its other readings as that one's
    // alternatives. With none, each different value is listed.
    const taken = new Set(
      assessment.flatMap((item) =>
        item.status === 'applicable' ? (parameterAt(item.path)?.template?.pk ?? []) : [],
      ),
    )
    const listed = new Set<string>()
    const partRecord = records.find((item) => item.key === `part:${part.id}`)
    for (const item of assessment) {
      if (item.status !== 'unsupported') {
        continue
      }
      const reading = parameterAt(item.path)
      // An existing Part needs no category for a value it has, or a started spec for a new maker.
      const offered = item.reason === 'new_manufacturer' || reading !== undefined
      if (offered && partRecord && saysChange(partRecord, item.path, reading)) {
        continue
      }
      if (reading?.template) {
        const key = JSON.stringify([reading.template.pk, reading.value])
        if (taken.has(reading.template.pk) || listed.has(key)) {
          continue
        }
        listed.add(key)
      }
      const companyDecision =
        (item.reason === 'new_manufacturer' || item.reason === 'new_supplier') &&
        decides(item.reason === 'new_manufacturer' ? 'manufacturer' : 'supplier')
      if (companyDecision) {
        continue
      }
      // With `/5`, a Part being created takes the value as a draft instead.
      const offer = catalogueCreation && spec ? draftOffer(catalogue, item, spec, drafts) : null
      if (offer === 'drafted') {
        continue
      }
      if (offer !== null) {
        offers.push({ ...offer, ...checked(offer.field) })
        continue
      }
      const shown = unsupportedValue(catalogue, item.path, item.reason, label, catalogueCreation)
      if (shown) {
        unsupported.push({ ...shown, ...checked(shown.field) })
      }
    }
    if (partRecord && unsupported.length) {
      partRecord.unsupported = [...unsupported, ...(partRecord.unsupported ?? [])].slice(0, 40)
    }
    if (partRecord && offers.length) {
      partRecord.draft_offers = offers.slice(0, 34)
    }
    if (!spec) {
      continue
    }
    for (const role of ['manufacturer', 'supplier'] as const) {
      const entry = catalogue[role]
      if (!entry || !decides(role) || !entry.company.name) {
        continue
      }
      const name = clip(entry.company.name)
      // One record per Part, so each choice is one edit with that Part's own number.
      record({
        key: `company:proposed:${role}:${part.id}`,
        type: 'company',
        // Several Parts can propose the same name, so the label says whose it is.
        label: clip(`${name} for ${spec.name}`),
        state: 'choose',
        target: null,
        part_ids: [part.id],
        decision: {
          code: 'company_proposed_new',
          detail: companyDecisionDetail(role, name, catalogueCreation),
        },
        proposed: {
          role,
          name,
          reason: entry.company.reason?.slice(0, 512) || null,
          number: ('mpn' in entry ? entry.mpn : entry.sku)?.slice(0, 256) || null,
          likely: likelyMatch(name, observedCompanies(role)),
          // Suppliers come from the batch's supplier draft; a manufacturer can be drafted here.
          ...(catalogueCreation && role === 'manufacturer' ? { can_create: true as const } : {}),
        },
      })
    }
  }

  // Locations group active lots by where they resolve; a lot with none needs a decision.
  const locations = new Map<
    string,
    {
      label: string
      lots: string[]
      state: BatchRecordDto['state']
      decision: BatchRecordDto['decision']
      mapped?: BatchRecordDto['mapped']
      made_by?: BatchRecordDto['made_by']
    }
  >()

  const place = (
    key: string,
    value: Omit<NonNullable<ReturnType<typeof locations.get>>, 'lots'>,
    lotId: string,
  ) => {
    const current = locations.get(key) ?? { ...value, lots: [] }
    current.lots.push(lotId)
    locations.set(key, current)
  }

  // The batch default may be a new location draft while the default stays unset, as approval reads it.
  const locationDraft = defaultLocationDraft(capture)

  for (const lot of activeLots) {
    const resolved = resolveLotLocation(capture, lot, lotGroups)
    if (resolved.status === 'conflict') {
      place(
        'location:conflict',
        {
          label: 'Conflicting locations',
          state: 'choose',
          decision: {
            code: 'location_conflict',
            detail: 'Evidence groups give different locations.',
          },
        },
        lot.id,
      )
    } else if (resolved.status === 'groups_unavailable') {
      place(
        'location:unavailable',
        {
          label: 'Location not yet known',
          state: 'choose',
          decision: {
            code: 'location_groups_unavailable',
            detail: 'These lots’ locations wait until evidence groups can be read.',
          },
        },
        lot.id,
      )
    } else if (resolved.location.mode === 'set') {
      const value = resolved.location.value
      place(
        `location:${value.pk}`,
        {
          label: label(value.observation_id, `Location ${value.pk}`),
          state: 'exists',
          decision: null,
          mapped: { model: 'location', pk: value.pk },
        },
        lot.id,
      )
    } else if (locationDraft && resolved.source === 'batch' && resolved.location.mode === 'unset') {
      place(
        `location:draft:${locationDraft.draftId}`,
        {
          label: clip(locationDraft.value.name),
          ...(locationDraft.parentValid
            ? {
                ...made.read({ kind: 'draft', subject_id: locationDraft.draftId }),
                decision: null,
              }
            : {
                state: 'choose',
                decision: {
                  code: 'location_draft_parent_invalid',
                  detail: 'Choose this new location’s parent again in Capture.',
                },
              }),
        },
        lot.id,
      )
    } else if (resolved.location.mode !== 'clear') {
      place(
        'location:none',
        {
          label: 'No location',
          state: 'choose',
          decision: { code: 'location_required', detail: 'Set a location for these lots.' },
        },
        lot.id,
      )
    }
  }
  // Lots adding stock to an existing Part are proposed its stock's locations.
  for (const proposed of match ? proposedLocations(capture, activeLots, match) : []) {
    records.push({
      key: `location:proposed:${proposed.pk}`,
      type: 'location',
      label: clip(proposed.label),
      state: 'choose',
      target: null,
      fields: [],
      part_ids: [],
      lot_ids: proposed.proposal.reasons.map((reason) => reason.lot_id),
      decision: null,
      mapped: { model: 'location', pk: proposed.pk },
      location_proposal: proposed.proposal,
    })
  }
  for (const [key, value] of locations) {
    records.push({
      key,
      type: 'location',
      label: value.label,
      state: value.state,
      target: null,
      fields: [],
      part_ids: [],
      lot_ids: value.lots,
      decision: value.decision,
      ...(value.mapped ? { mapped: value.mapped } : {}),
      ...(value.made_by ? { made_by: value.made_by } : {}),
    })
  }

  const quantityOf = (quantity: (typeof activeLots)[number]['quantity']) =>
    quantity.mode === 'set' ? quantity.value : null

  const partIds = new Set(parts.map((part) => part.id))
  const addedLots = new Set(
    lotRounds.flatMap((lot) => (inInvenTree(lot.claimed_by) ? [lot.lot_id] : [])),
  )

  for (const lot of activeLots) {
    const outcomes = outcomesOf(lot.id)
    const estimates = inheritsEstimate(lot)
    // The estimate is the facts record's, and is withdrawn once that stops being current.
    const typedEstimate = estimates ? lotEstimate(lot, proposals) : { kind: 'untyped' as const }
    const estimated =
      estimates && lot.estimated_quantity !== undefined && typedEstimate.kind !== 'withdrawn'
    // An estimate is used by its outcome: a held one fills nothing until answered.
    const estimateOutcome = estimated ? estimateUse(outcomes) : undefined
    const quantity = estimates
      ? estimated && estimateOutcome?.used !== 'held'
        ? (lot.estimated_quantity ?? null)
        : null
      : quantityOf(lot.quantity)
    const lotValues = lotProposedValues(
      lot,
      typedEstimate,
      match?.lots.find((item) => item.lot_id === lot.id),
      mediaKinds,
    )
    const estimate = lotValues.find((value) => value.field === 'quantity')
    const estimateOrigin: Origin =
      typedEstimate.kind === 'current'
        ? {
            kind: 'estimate',
            step: 'examine',
            proposal_id: typedEstimate.proposalId,
            // It fills the field, so it is no longer proposed with its level and sources beside it.
            ...(estimate?.confidence ? { confidence: estimate.confidence } : {}),
            ...(estimate?.sources ? { sources: estimate.sources } : {}),
            ...(estimate?.stated_reason ? { stated_reason: estimate.stated_reason } : {}),
          }
        : ESTIMATE
    const undetermined = typedEstimate.kind === 'withdrawn' ? typedEstimate.undetermined : undefined
    const quantityOrigin: Origin = estimated
      ? agentOrigin(estimateOrigin, estimateOutcome)
      : undetermined
        ? {
            kind: 'undetermined',
            step: 'examine',
            proposal_id: undetermined.proposalId,
            why: undetermined.why,
          }
        : OPERATOR
    const hasPart = lot.part_subject_id !== null && partIds.has(lot.part_subject_id)
    // One decision per record: a lot needs its Part before its quantity matters. An
    // estimate's outcome replaces its Accept: a held or unconfirmed value is asked about instead.
    const undecided = !hasPart
      ? { code: 'part_choice_required' as const, detail: 'Choose the Part for this lot.' }
      : (agentIssues(lotAgentUse(outcomes)).at(0) ??
        (estimated && !estimateOutcome
          ? {
              code: 'quantity_required' as const,
              detail: 'Accept or replace the estimated quantity on this lot before approving it.',
            }
          : quantity === null
            ? { code: 'quantity_required' as const, detail: 'Set an exact quantity for this lot.' }
            : null))
    // An approved lot asks for nothing: no answer changes what its round imports.
    const approved = approvedLots.has(lot.id)
    const decision = approved ? null : undecided

    // An accepted value already fills its field, where the lot has none of its own.
    const leftOut = (value: { field: string }) =>
      leftOutOfConfirmAll(outcomes, value, outcomeFor(outcomes, value)?.used === 'accepted')

    // Confirming every stock detail also accepts the estimate they were read with.
    const stock = stockRecordView({
      capture,
      lot,
      proposals,
      media: mediaKinds,
      // A held quantity is not in use, so there is no count to mark approximate.
      estimate:
        estimated && typedEstimate.kind === 'current' && estimateOutcome?.used !== 'held'
          ? (estimate?.value ?? null)
          : null,
      // The approximate mark is confirmed with the quantity it describes.
      leftOut: (field) => leftOut({ field: field === 'approximate' ? 'quantity' : field }),
    })
    const proposedValues = [...lotValues, ...stock.values]
    const filled = agentStockFields(outcomes, stock.fields, proposedValues)
    const values = usedValues(
      outcomes,
      proposedValues,
      (value) => value.field === 'quantity' || filled.some((item) => item.name === value.field),
    )
    const lotState = addedLots.has(lot.id) ? 'exists' : 'new'
    const asked = approved ? undefined : askedLines(outcomes)
    const identity = lotIdentity(outcomes)
    records.push({
      key: `stock_item:${lot.id}`,
      type: 'stock_item',
      label: lot.label,
      state: decision ? 'choose' : lotState,
      target: null,
      fields: [field('quantity', quantity, quantityOrigin), ...stock.fields, ...filled],
      part_ids: hasPart ? [lot.part_subject_id!] : [],
      lot_ids: [lot.id],
      decision,
      ...(asked ? { asked } : {}),
      ...(identity ? { identity } : {}),
      ...(values.length ? { proposed_values: values } : {}),
      ...(stockDetails ? {} : { stock_details_unapplied: true as const }),
      ...(stock.confirmAll
        ? {
            confirm_all: {
              kind: 'lot' as const,
              id: lot.id,
              ...(estimate && !leftOut(estimate)
                ? { quantity: { mode: 'set' as const, value: estimate.value } }
                : {}),
              stock: stock.confirmAll,
            },
          }
        : {}),
    })
  }

  const kept = keptOutputs(processing)
  const order = new Map<string, number>(RECORD_TYPES.map((type, index) => [type, index]))
  records.sort(
    (left, right) =>
      order.get(left.type)! - order.get(right.type)! ||
      (left.type === 'tag' ? left.label.localeCompare(right.label) : 0),
  )
  return {
    batch_id: capture.id,
    revision: capture.revision,
    counts: RECORD_TYPES.map((type) => {
      const ofType = records.filter((item) => item.type === type)
      return {
        type,
        new: ofType.filter((item) => item.state === 'new').length,
        existing: ofType.filter((item) => item.state === 'exists' || item.state === 'update')
          .length,
        decide: ofType.filter((item) => item.state === 'choose' || item.state === 'unsupported')
          .length,
      }
    }),
    records: records.map((item) => withKeptOutputs(item, kept)),
  }
}
