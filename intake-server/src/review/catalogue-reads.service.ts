import type { Pool, PoolClient } from 'pg'
import type {
  CaptureObservationDto,
  InventoryMappingDto,
  CatalogueDraftKind,
  InventoryModelDto,
  ManualIssueDto,
  ManualPreviewDto,
} from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  catalogueCreateKey,
  type CatalogueBinding,
  type CatalogueRef,
} from '#/execution/effects/catalogue-plan.ts'
import { verifyBytes } from '#/db/authority.ts'
import { fail } from '#/capture/model.ts'
import type { MatchListResult, MatchReader } from '#/inventory/match-reads.ts'
import type { MatchListOperation } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import { lotOfDraft } from './catalogue-bindings.service.ts'
import {
  CLASH_PAGE,
  clashIn,
  clashRead,
  twinIn,
  twinRead,
  type ClashRow,
  type ExistingRecord,
} from './catalogue-clashes.ts'
import { draftIssue, draftName } from './catalogue-material.ts'
import { journalledReader, listIntent } from './match/match-gate.service.ts'
import { selectDraftListReads } from './match/match-validations.repository.ts'
import type { ManualMaterial } from './model.ts'

/** Pages a name search takes: a short name can match the text of many others. */
const MAX_CLASH_PAGES = 5
const READS_AT_ONCE = 3

type Catalogue = readonly CatalogueBinding[]

function list(reader: MatchReader, operation: MatchListOperation) {
  return reader.list(operation) as Promise<MatchListResult<ClashRow>>
}

function pageOf(operation: MatchListOperation, page: number): MatchListOperation {
  return 'offset' in operation ? { ...operation, offset: page * CLASH_PAGE } : operation
}

/**
 * The record that would refuse the create, null when the whole list was read without one,
 * `too_many` when the list is too long to read, or `unknown`. A list that spans pages counts as whole when its total held and every row came once:
 * a row missed by a change between pages is still refused by InvenTree when the create is sent.
 */
async function findClash(
  reader: MatchReader,
  operation: MatchListOperation,
  catalogue: Catalogue,
  binding: CatalogueBinding,
) {
  const seen = new Set<string>()
  let total: number | undefined
  for (let page = 0; page < MAX_CLASH_PAGES; page += 1) {
    const result = await list(reader, pageOf(operation, page))
    if (result.kind !== 'found' || (total !== undefined && result.count !== total)) {
      return 'unknown'
    }
    const clash = clashIn(catalogue, binding, result.rows)
    if (clash) {
      return clash
    }
    total = result.count
    const before = seen.size
    result.rows.forEach((row) => seen.add(row.pk))
    if (seen.size !== before + result.rows.length) {
      return 'unknown'
    }
    if (seen.size === total) {
      return null
    }
    if (!result.rows.length) {
      return 'unknown'
    }
  }
  return 'too_many'
}

function uncheckedText(binding: CatalogueBinding, reason: 'unknown' | 'too_many') {
  return reason === 'unknown'
    ? `InvenTree couldn’t be checked for ${draftName(binding)}. No executable preparation was created; prepare again.`
    : `Too many InvenTree records match the name of ${draftName(binding)} to check it. Use a record InvenTree has, or a longer name.`
}

function clashIssue(
  binding: CatalogueBinding,
  lotId: string,
  { supplierOnly, ...existing }: ExistingRecord & { supplierOnly?: true },
) {
  const label = binding.kind === 'category_parameter' ? '' : ` “${existing.label}”`
  const use = supplierOnly
    ? 'Mark it as a manufacturer there, then use it instead.'
    : 'Use it instead.'
  return draftIssue(
    'catalogue_record_exists',
    `InvenTree would refuse ${draftName(binding)}: it already has this record${label}. ${use}`,
    binding,
    lotId,
    existing,
  )
}

/** Runs `work` for each item, a few at a time, keeping the items' order in the results. */
async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>) {
  const results: R[] = []
  for (let offset = 0; offset < items.length; offset += READS_AT_ONCE) {
    results.push(...(await Promise.all(items.slice(offset, offset + READS_AT_ONCE).map(work))))
  }
  return results
}

/**
 * Blocks each new draft InvenTree would refuse as a duplicate, naming the record it has, and each
 * whose list couldn't be read in full: a refused or partial list is never absence. Run before the
 * detail reads, which then prove a category these lists were filtered by still exists.
 */
export async function observeCatalogueClashes(
  pool: Pool,
  reader: MatchReader | undefined,
  scope: { batchId: string; commandId: string },
  material: Pick<ManualMaterial, 'catalogue'>,
  catalogue: Catalogue,
  deadline: number,
): Promise<ManualIssueDto[]> {
  const issues = await eachOf(
    catalogue.filter((binding) => !binding.prior),
    async (binding) => {
      const operation = clashRead(catalogue, binding)
      if (!operation) {
        return []
      }
      const lotId = lotOfDraft(material, binding.draftId)
      const journal =
        reader &&
        journalledReader(
          pool,
          reader,
          { ...scope, subjectKind: 'catalogue_draft', subjectId: binding.draftId },
          deadline,
        ).reader
      const clash = journal ? await findClash(journal, operation, catalogue, binding) : 'unknown'
      if (clash === null) {
        return []
      }
      return typeof clash === 'string'
        ? [draftIssue('inventory_read_unavailable', uncheckedText(binding, clash), binding, lotId)]
        : [clashIssue(binding, lotId, clash)]
    },
  )
  return issues.flat()
}

/**
 * Notes each new category or manufacturer whose name InvenTree has in another case, which it would
 * accept. A note never holds a preparation, so a read that fails leaves none.
 */
export async function catalogueNotes(
  reader: MatchReader | undefined,
  catalogue: Catalogue,
  deadline: number,
): Promise<NonNullable<ManualPreviewDto['catalogue_notes']>> {
  const notes = await eachOf(
    catalogue.filter((binding) => !binding.prior),
    async (binding) => {
      const operation = twinRead(catalogue, binding)
      const left = Math.floor(deadline - clock.now())
      if (!reader || !operation || left < 1) {
        return []
      }
      const result = await reader.list(operation, Math.min(left, 5000))
      const twin = result.kind === 'found' ? twinIn(binding, result.rows as ClashRow[]) : null
      return twin ? [{ operation_key: catalogueCreateKey(binding), existing: twin }] : []
    },
  )
  return notes.flat()
}

export interface CatalogueDetailRead {
  model: InventoryModelDto
  pk: string
  label: string
  mapping: InventoryMappingDto
}

/** The records already in InvenTree that a new draft names, each read again as Capture observed it. */
export function catalogueDetailReads(
  catalogue: Catalogue,
  observationOf: (
    model: 'category' | 'parameter_template',
    pk: string,
  ) => Pick<CaptureObservationDto, 'label' | 'mapping'> | undefined,
): CatalogueDetailRead[] {
  return catalogue
    .filter((binding) => !binding.prior)
    .flatMap(({ spec }) =>
      Object.entries(NAMED_MODELS).flatMap(([field, model]) => {
        const reference = (spec as Record<string, unknown>)[field] as
          CatalogueRef | null | undefined
        if (!reference || !('pk' in reference)) {
          return []
        }
        const observation = observationOf(model, reference.pk)
        if (!observation?.mapping) {
          fail('catalogue_observation_missing', 409)
        }
        const { label, mapping } = observation
        return [{ model, pk: reference.pk, label, mapping }]
      }),
    )
}

const NAMED_MODELS = {
  parent: 'category',
  category: 'category',
  template: 'parameter_template',
} as const

const MADE_MODELS = {
  category: 'category',
  parameter_template: 'parameter_template',
  category_parameter: 'category_parameter',
  manufacturer: 'company',
} as const satisfies Record<CatalogueDraftKind, InventoryModelDto>

/**
 * The records earlier runs made from this plan's drafts, each read to prove InvenTree still has
 * it: a deleted one would rule out all that names it once the run starts, and the link list
 * InvenTree gives for a deleted category doesn't say it is gone.
 */
export function madeCatalogueReads(catalogue: Catalogue) {
  return catalogue.flatMap((binding) =>
    binding.prior
      ? [{ model: MADE_MODELS[binding.kind], pk: binding.prior.pk, made: binding }]
      : [],
  )
}

/**
 * Whether a record an earlier run made can still be what its draft is: the same check the run
 * makes before each create that names it. Its name isn't compared, since someone may rename it.
 */
export function madeRecordUsable(
  catalogue: Catalogue,
  { kind, spec }: CatalogueBinding,
  mapping: InventoryMappingDto | undefined,
) {
  if (!mapping) {
    return false
  }
  switch (mapping.kind) {
    case 'category':
      return kind === 'category'
    case 'parameter_template':
      // A template for anything but Parts doesn't read as one at all (`InventoryMapping`).
      return kind === 'parameter_template' && mapping.enabled
    case 'category_parameter':
      return (
        kind === 'category_parameter' &&
        // One whose category or template this plan doesn't hold was checked when it was made.
        [
          [spec.category, mapping.category_id] as const,
          [spec.template, mapping.template_id] as const,
        ].every(([reference, pk]) => [null, pk].includes(knownPk(catalogue, reference)))
      )
    case 'company':
      return kind === 'manufacturer' && mapping.manufacturer
  }
}

function knownPk(catalogue: Catalogue, reference: CatalogueRef) {
  return 'pk' in reference
    ? reference.pk
    : (catalogue.find((item) => item.draftId === reference.draftId)?.prior?.pk ?? null)
}

export function madeRecordIssue(
  material: Pick<ManualMaterial, 'catalogue'>,
  binding: CatalogueBinding,
  found: boolean,
) {
  const problem = found
    ? 'can no longer be used. Look at it in InvenTree, or draft a new one.'
    : 'couldn’t be read in InvenTree. Prepare again. If it was deleted there, draft a new one.'
  return draftIssue(
    found ? 'target_choice_changed' : 'inventory_read_unavailable',
    `The record an earlier round made for ${draftName(binding)} ${problem}`,
    binding,
    lotOfDraft(material, binding.draftId),
  )
}

/** The receipt a read of an earlier run's record must hold, whatever the record is called now. */
export function madeReceipt(catalogue: Catalogue, binding: CatalogueBinding, bytes: Buffer) {
  const { label, mapping } = strictJson(bytes.toString('utf8')) as {
    label?: string
    mapping?: InventoryMappingDto
  }
  if (!madeRecordUsable(catalogue, binding, mapping)) {
    fail('retained_preparation_corrupt', 409)
  }
  const { pk } = binding.prior!
  return { model: MADE_MODELS[binding.kind], pk, outcome: 'found', label, mapping }
}

/** Refuses a preparation whose journalled reads aren't exactly the ones its new drafts need. */
export async function requireCatalogueReads(
  client: PoolClient,
  scope: { batchId: string; commandId: string },
  catalogue: Catalogue,
) {
  const reads = await selectDraftListReads(client, scope.batchId, scope.commandId)
  const expected = new Map(
    catalogue
      .filter((binding) => !binding.prior)
      .flatMap((binding) => {
        const operation = clashRead(catalogue, binding)
        return operation ? [[binding.draftId, operation] as const] : []
      }),
  )
  const pages = new Map<string, number>()
  for (const read of reads) {
    const operation = expected.get(read.draftId)
    const page = pages.get(read.draftId) ?? 0
    verifyBytes(read.intentBytes, read.intentDigest)
    verifyBytes(read.receiptBytes, read.receiptDigest)
    if (
      !operation ||
      read.outcome === 'unavailable' ||
      read.sequence !== page + 1 ||
      canonicalRecord(listIntent(pageOf(operation, page))) !== read.intentBytes.toString('utf8')
    ) {
      fail('retained_preparation_corrupt', 409)
    }
    pages.set(read.draftId, page + 1)
  }
  if (pages.size !== expected.size) {
    fail('retained_preparation_corrupt', 409)
  }
}
