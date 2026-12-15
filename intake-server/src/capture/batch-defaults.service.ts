import type { Pool } from 'pg'

import {
  validate,
  type BatchDefaultRecordDto,
  type BatchDefaultsDto,
  type BatchDefaultsUpdateDto,
  type CaptureCreationNoticeDto,
  type CatalogueModelDto,
  type CatalogueRecordDto,
} from '@invimport/contracts'

import { transaction } from '#/db/database.ts'

import type { CatalogueReader, CatalogueRecordLookup } from './catalogue.ts'
import { fail, type CaptureBinding as Binding } from './model.ts'
import {
  insertBatchDefaults,
  selectBatchDefaults,
  selectCreationDefaults,
  updateBatchDefaults,
} from './settings.repository.ts'
import { requireCurrentTargetContext } from './target-context.service.ts'

type SavedRow = { revision: bigint; locationPk: bigint | null; supplierPk: bigint | null }

async function lookup(
  catalogue: CatalogueReader | undefined,
  model: CatalogueModelDto,
  pk: bigint | null,
): Promise<CatalogueRecordLookup | undefined> {
  if (pk === null) {
    return undefined
  }
  return catalogue ? catalogue.record(model, pk.toString()) : { status: 'unavailable' }
}

/**
 * Catalogue lookups for these PKs, fenced on both sides so a rotated target context never
 * answers for, or with records from, the retired one.
 */
async function fencedLookups(
  pool: Pool,
  binding: Binding,
  catalogue: CatalogueReader | undefined,
  pks: { location: bigint | null; supplier: bigint | null },
) {
  await requireCurrentTargetContext(pool, binding)
  const [location, supplier] = await Promise.all([
    lookup(catalogue, 'location', pks.location),
    lookup(catalogue, 'supplier', pks.supplier),
  ])
  await requireCurrentTargetContext(pool, binding)
  return { location, supplier }
}

function shown(
  pk: bigint | null,
  found: CatalogueRecordLookup | undefined,
): BatchDefaultRecordDto | null {
  if (pk === null || !found) {
    return null
  }
  return {
    pk: pk.toString(),
    label: found.status === 'found' ? found.record.name : null,
    status: found.status,
  }
}

function defaultsResult(
  row: SavedRow,
  found: Awaited<ReturnType<typeof fencedLookups>>,
): BatchDefaultsDto {
  const result = {
    revision: row.revision.toString(),
    location: shown(row.locationPk, found.location),
    supplier: shown(row.supplierPk, found.supplier),
  }
  validate('BatchDefaults', result)
  return result
}

/** The saved defaults, each checked against InvenTree so Settings can name it or say it's gone. */
export async function readBatchDefaults(
  pool: Pool,
  binding: Binding,
  catalogue: CatalogueReader | undefined,
): Promise<BatchDefaultsDto> {
  const row = await selectBatchDefaults(pool, binding)
  if (!row) {
    await requireCurrentTargetContext(pool, binding)
    return { revision: '0', location: null, supplier: null }
  }
  const found = await fencedLookups(pool, binding, catalogue, {
    location: row.locationPk,
    supplier: row.supplierPk,
  })
  return defaultsResult(row, found)
}

/** A newly chosen record must exist; an unchanged one may have gone missing since it was saved. */
function requireChosen(
  chosen: bigint | null,
  saved: bigint | null | undefined,
  found: CatalogueRecordLookup | undefined,
) {
  if (chosen === null || chosen === saved || found?.status === 'found') {
    return
  }
  if (found?.status === 'not_found') {
    fail('batch_default_not_found', 422)
  }
  fail('catalogue_unavailable', 503)
}

export async function saveBatchDefaults(
  pool: Pool,
  binding: Binding,
  input: BatchDefaultsUpdateDto,
  catalogue: CatalogueReader | undefined,
): Promise<BatchDefaultsDto> {
  validate('BatchDefaultsUpdate', input)
  const values = {
    locationPk: input.location_pk === null ? null : BigInt(input.location_pk),
    supplierPk: input.supplier_pk === null ? null : BigInt(input.supplier_pk),
  }
  const previous = await selectBatchDefaults(pool, binding)
  // A stale save is a conflict, whatever the catalogue would say about its records.
  if ((previous?.revision.toString() ?? '0') !== input.expected_revision) {
    fail('revision_conflict', 412)
  }
  const found = await fencedLookups(pool, binding, catalogue, {
    location: values.locationPk,
    supplier: values.supplierPk,
  })
  requireChosen(values.locationPk, previous?.locationPk, found.location)
  requireChosen(values.supplierPk, previous?.supplierPk, found.supplier)
  const row = await transaction(pool, async (client) => {
    await requireCurrentTargetContext(client, binding)
    const expected = BigInt(input.expected_revision)
    const written =
      input.expected_revision === '0'
        ? await insertBatchDefaults(client, binding, values, 1n)
        : await updateBatchDefaults(client, binding, values, expected, expected + 1n)
    return written[0] ?? fail('revision_conflict', 412)
  })
  // The committed row, not a later read, so a save never reports another tab's values.
  return defaultsResult(row, found)
}

/** What a new batch copies at creation, resolved before its transaction opens. */
export interface CreationDefaults {
  location?: Extract<CatalogueRecordDto, { kind: 'location' }>
  supplier?: Extract<CatalogueRecordDto, { kind: 'supplier' }>
  autoTags: boolean
  instructions: string
  notices: CaptureCreationNoticeDto[]
}

function notice(
  field: CaptureCreationNoticeDto['field'],
  found: CatalogueRecordLookup | undefined,
): CaptureCreationNoticeDto[] {
  if (!found || found.status === 'found') {
    return []
  }
  return [
    { field, code: found.status === 'not_found' ? 'default_not_found' : 'default_unavailable' },
  ]
}

/**
 * Reads the app-level defaults and checks the saved records against InvenTree. A record that
 * can't be found or checked is left out and noted. Runs outside the creation transaction, so a
 * record deleted in between is still copied; the batch's review freshness catches it later.
 */
export async function resolveCreationDefaults(
  pool: Pool,
  binding: Binding,
  catalogue: CatalogueReader | undefined,
): Promise<CreationDefaults> {
  const saved = await selectCreationDefaults(pool, binding)
  const row = saved.rows[0]
  const { location, supplier } = await fencedLookups(pool, binding, catalogue, {
    location: row.location_pk === null ? null : BigInt(row.location_pk),
    supplier: row.supplier_pk === null ? null : BigInt(row.supplier_pk),
  })
  return {
    ...(location?.status === 'found' && location.record.kind === 'location'
      ? { location: location.record }
      : {}),
    ...(supplier?.status === 'found' && supplier.record.kind === 'supplier'
      ? { supplier: supplier.record }
      : {}),
    autoTags: row.auto_tags ?? false,
    instructions: row.instructions ?? '',
    notices: [...notice('location', location), ...notice('supplier', supplier)],
  }
}
