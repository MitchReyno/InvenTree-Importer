import { createHash } from 'node:crypto'

import { strictJson } from '@invimport/contracts/json'

import { responseObject, responsePk } from '#/execution/response.ts'

/** What one scan of a run's own `bi1:` key proves (design D4). */
export type ScanOutcome =
  { kind: 'unowned' } | { kind: 'owner'; pk: string } | { kind: 'unreadable' }

/** The journalled specification of a `/4` key scan; `step` keeps each scan's bytes distinct. */
export interface ScanSpecification {
  kind: 'scan_key'
  step: 'before_create' | 'read_back'
  barcode: string
}

/** InvenTree stores a barcode as the MD5 of its data (`barcode_scan_miss.json`). */
export function keyHash(barcode: string) {
  return createHash('md5').update(barcode).digest('hex')
}

/** `barcode_scan_miss.json`'s keys, and `barcode_scan_hit.json`'s. */
const MISS_KEYS = ['barcode_data', 'barcode_hash', 'error', 'plugin'].join(',')
const HIT_KEYS = ['barcode_data', 'barcode_hash', 'plugin', 'stockitem', 'success'].join(',')

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Only the recorded shapes prove anything: a 400 "No match found for barcode data" from plugin
 * "None", or a 200 from `InvenTreeBarcode` naming one stock item. Any other status, plugin, model
 * key or field is unreadable.
 */
export function classifyScan(status: number | null, bytes: Buffer | null, barcode: string) {
  const unreadable: ScanOutcome = { kind: 'unreadable' }
  let body: Record<string, unknown> | null
  try {
    body = bytes ? object(strictJson(bytes.toString('utf8'))) : null
  } catch {
    return unreadable
  }
  if (!body || body.barcode_data !== barcode || body.barcode_hash !== keyHash(barcode)) {
    return unreadable
  }
  const keys = Object.keys(body).sort().join(',')
  if (
    status === 400 &&
    keys === MISS_KEYS &&
    body.plugin === 'None' &&
    body.error === 'No match found for barcode data'
  ) {
    return { kind: 'unowned' } as ScanOutcome
  }
  const item = object(body.stockitem)
  if (status === 200 && keys === HIT_KEYS && body.plugin === 'InvenTreeBarcode' && item) {
    try {
      return { kind: 'owner', pk: responsePk(item.pk) } as ScanOutcome
    } catch {
      return unreadable
    }
  }
  return unreadable
}

export function scanSpecification(value: Buffer): ScanSpecification | null {
  try {
    const spec = object(strictJson(value.toString('utf8')))
    return spec?.kind === 'scan_key' && typeof spec.barcode === 'string'
      ? (spec as unknown as ScanSpecification)
      : null
  } catch {
    return null
  }
}

/**
 * The item a `/4` conflict names, from the conflict's own read: a scan naming the key's owner, or
 * the stock item read that found another barcode on it.
 */
export function conflictOwner(bytes: Buffer): string | null {
  try {
    const body = object(JSON.parse(bytes.toString('utf8')))
    return responsePk(object(body?.stockitem)?.pk ?? body?.pk)
  } catch {
    return null
  }
}

/** The journalled specification of a `/4` link step's item read (design D4 step 3). */
export interface ItemReadSpecification {
  kind: 'get_stock'
  step: 'before_link'
  pk: string
}

export function itemReadSpecification(value: Buffer): ItemReadSpecification | null {
  try {
    const spec = object(strictJson(value.toString('utf8')))
    return spec?.kind === 'get_stock' && typeof spec.pk === 'string'
      ? (spec as unknown as ItemReadSpecification)
      : null
  } catch {
    return null
  }
}

/**
 * The barcode hash an item read shows for the item it asked for: empty when it has none, or null
 * when the reply proves nothing.
 */
export function itemBarcodeHash(status: number | null, bytes: Buffer | null, pk: string) {
  if (status !== 200 || !bytes) {
    return null
  }
  try {
    const row = responseObject(bytes)
    return responsePk(row.pk) === pk &&
      typeof row.barcode_hash === 'string' &&
      /^([0-9a-f]{32})?$/.test(row.barcode_hash)
      ? row.barcode_hash
      : null
  } catch {
    return null
  }
}
