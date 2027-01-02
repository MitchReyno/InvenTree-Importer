import { IntakeError } from '#/errors/intake-error.ts'
import {
  CATEGORY_PATH_MAX_CHARACTERS,
  PositivePk,
  validate,
  type InventoryMappingDto,
  type InventoryModelDto,
} from '@invimport/contracts'
import type { ReadOperation } from '#/inventory/transport.ts'
import { strictJson } from '@invimport/contracts/json'
import { approvedTagsPresent } from '#/inventory/tags.ts'
import type { ObservedPartIdentity } from '#/inventory/part-identity.ts'
import { templateValues } from '#/inventory/parameter-values.ts'
import type { CaptureRead, CaptureReadOperation } from './routes.ts'
import { CaptureError, fail } from './model.ts'
import { readBoundedBody } from './bounded-body.ts'
import { log } from '#/events/log.ts'
import { storableText } from '#/db/storable-text.ts'

const READ_BODY_MAX_BYTES = 64 * 1024
const READ_BODY_DEADLINE_MS = 5000

/** InvenTree answered a read with a failure status or no body. */
class InventoryAnswerUnusable extends IntakeError {
  readonly code = 'inventory_answer_unusable'
}

/** Receives only a semantically constrained read closure, never a stock-send capability. */
export function captureRead(read: (operation: ReadOperation) => Promise<Response>): CaptureRead {
  return async (operation) => {
    try {
      const response = await read({
        kind:
          operation.model === 'part' && operation.includeTags
            ? 'get_tagged_part'
            : readKind(operation.model),
        pk: operation.pk,
      })
      if (!response.ok || !response.body) {
        // The answer is already unusable; a failed cancel cannot change that.
        await response.body?.cancel().catch(() => undefined)
        throw new InventoryAnswerUnusable('inventory_answer_unusable', {
          context: { status: response.status },
        })
      }
      const bytes = await readBoundedBody(response.body, READ_BODY_MAX_BYTES, READ_BODY_DEADLINE_MS)
      return decodeInventoryObservation(operation, bytes)
    } catch (error) {
      // The refusal carries none of this, so the cause is logged here.
      log.warn({
        event: 'inventory_read_failed',
        refusal_code: 'inventory_read_unavailable',
        error,
      })
      // Kept for callers that log the refusal; the public answer is the refusal envelope, without it.
      throw new CaptureError(503, 'inventory_read_unavailable', undefined, { cause: error })
    }
  }
}

export function readKind(model: InventoryModelDto): ReadOperation['kind'] {
  const kinds = {
    part: 'get_part',
    location: 'get_location',
    category: 'get_category',
    parameter_template: 'get_parameter_template',
    category_parameter: 'get_category_parameter',
    company: 'get_company',
  } as const
  return kinds[model]
}

function readMapping(
  model: InventoryModelDto,
  row: Record<string, unknown>,
): InventoryMappingDto | null {
  let value: unknown
  if (model === 'category') {
    value = { kind: model }
  } else if (model === 'parameter_template') {
    value = { kind: model, model_type: row.model_type, enabled: row.enabled }
  } else if (model === 'category_parameter') {
    value = { kind: model, category_id: exactPk(row.category), template_id: exactPk(row.template) }
  } else if (model === 'company') {
    value = { kind: model, manufacturer: row.is_manufacturer, supplier: row.is_supplier }
  } else {
    return null
  }
  validate('InventoryMapping', value)
  return value as InventoryMappingDto
}

/** A category's or location's path, left out when InvenTree sent none. */
function treePlacement(row: Record<string, unknown>) {
  const path = treePath(row)
  return path ? { path } : {}
}

/** A category's path and kind, each left out when InvenTree sent none. */
function categoryPlacement(row: Record<string, unknown>) {
  const structural = row.structural ?? null
  if (structural !== null && typeof structural !== 'boolean') {
    fail('inventory_response_invalid', 503)
  }
  return { ...treePlacement(row), ...(structural === null ? {} : { structural }) }
}

function treePath(row: Record<string, unknown>) {
  const path = row.pathstring ?? null
  if (path === null || path === '') {
    return null
  }
  const bounded = typeof path === 'string' && [...path].length <= CATEGORY_PATH_MAX_CHARACTERS
  if (!bounded || !storableText(path)) {
    fail('inventory_response_invalid', 503)
  }
  return path
}

/** A Part's category, or null for one InvenTree keeps in none. */
function partCategory(row: Record<string, unknown>) {
  const category = exactPk(row.category)
  if (category === null) {
    return null
  }
  if (
    typeof category !== 'string' ||
    !new RegExp(PositivePk.pattern!).test(category) ||
    BigInt(category) > 9223372036854775807n
  ) {
    fail('inventory_response_invalid', 503)
  }
  return category
}

function exactPk(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
}

export function decodeInventoryObservation(operation: CaptureReadOperation, bytes: Buffer) {
  const value: unknown = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('inventory_response_invalid', 503)
  }
  const row = value as Record<string, unknown>
  const pk = typeof row.pk === 'number' && Number.isSafeInteger(row.pk) ? String(row.pk) : row.pk
  const label =
    operation.model === 'category_parameter'
      ? `Category ${exactPk(row.category)} / template ${exactPk(row.template)}`
      : row.name
  if (pk !== operation.pk || typeof label !== 'string' || !label.length || label.length > 256) {
    fail('inventory_response_invalid', 503)
  }
  const mapping = readMapping(operation.model, row)
  let partIdentity: ObservedPartIdentity | undefined
  if (operation.model === 'part' && Object.hasOwn(row, 'category')) {
    const category = partCategory(row)
    if (operation.includeTags) {
      if (!approvedTagsPresent([], row.tags)) {
        fail('inventory_response_invalid', 503)
      }
      partIdentity = { category_id: category, tags: row.tags as string[] }
    } else {
      partIdentity = { category_id: category }
    }
  }
  const values = operation.model === 'parameter_template' ? templateValues(row) : null
  const placement =
    operation.model === 'category'
      ? categoryPlacement(row)
      : operation.model === 'location'
        ? treePlacement(row)
        : {}
  return {
    label,
    ...(mapping ? { mapping } : {}),
    ...placement,
    ...(partIdentity ? { partIdentity } : {}),
    ...(values ? { templateValues: values } : {}),
  }
}
