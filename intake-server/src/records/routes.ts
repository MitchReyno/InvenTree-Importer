import { IntakeError } from '#/errors/intake-error.ts'
import type { FastifyInstance } from 'fastify'
import {
  schemas,
  type BatchRecordDto,
  type BatchRecordsDto,
  type RecordExistingLookupRequestDto,
  type RecordExistingValuesDto,
  type ExistingPartHoldingsDto,
} from '@invimport/contracts'
import { answerRefusals } from '#/api/errors.ts'
import { pathId } from '#/api/request.ts'
import { bootstrap, type DevConfig } from '#/config.ts'
import { fail } from '#/capture/model.ts'
import { routeIdContext } from '#/errors/foreign.ts'

function resolveMappedRecords(
  projection: BatchRecordsDto,
  keys: readonly string[],
): BatchRecordDto[] {
  const byKey = new Map(projection.records.map((record) => [record.key, record]))
  const selected: BatchRecordDto[] = []
  for (const key of keys) {
    const record = byKey.get(key)
    if (record?.mapped) {
      selected.push(record)
    }
  }
  return selected
}

/** An unexpected failure reading a batch's records; the original error is its cause. */
class RecordsReadFailed extends IntakeError {
  readonly code = 'records_read_failed'
}

/** A read model only: edits go through the capture edit route. */
export function registerRecords(
  app: FastifyInstance,
  config: DevConfig,
  read: (batchId: string) => Promise<BatchRecordsDto>,
  /** Absent where no target is configured; the route then says the values are unavailable. */
  existing?: {
    read: (records: readonly BatchRecordDto[]) => Promise<RecordExistingValuesDto>
    part: (pk: string) => Promise<ExistingPartHoldingsDto>
    /** Refuses once the target context has rotated, before and after target traffic. */
    fence: () => Promise<void>
  },
) {
  const configured = bootstrap(config).status === 'configured'
  app.register(async (scope) => {
    scope.setErrorHandler(
      answerRefusals({
        message: () => 'Batch records are unavailable.',
        wrap: (cause, request) =>
          new RecordsReadFailed('records_read_failed', { cause, context: routeIdContext(request) }),
      }),
    )
    scope.get(
      '/api/v1/batches/:id/records',
      { schema: { response: { 200: schemas.BatchRecords } } },
      (request) => {
        const id = pathId(request)
        if (!configured) {
          fail('setup_required', 503)
        }
        return read(id)
      },
    )
    // Read only when Records asks, so opening Records never waits on the target.
    scope.get(
      '/api/v1/batches/:id/records/existing',
      { schema: { response: { 200: schemas.RecordExistingValues } } },
      async (request) => {
        const id = pathId(request)
        if (!configured) {
          fail('setup_required', 503)
        }
        if (!existing) {
          fail('target_unavailable', 503)
        }
        const records = (await read(id)).records
        await existing.fence()
        const result = await existing.read(records)
        await existing.fence()
        return result
      },
    )
    // Only a Part the batch maps, so the route can't read the target's others.
    scope.get(
      '/api/v1/batches/:id/records/existing/parts/:part_pk',
      { schema: { response: { 200: schemas.ExistingPartHoldings } } },
      async (request) => {
        const id = pathId(request)
        const pk = (request.params as { part_pk: string }).part_pk
        if (!configured) {
          fail('setup_required', 503)
        }
        if (!existing) {
          fail('target_unavailable', 503)
        }
        const { records } = await read(id)
        if (!records.some(({ mapped }) => mapped?.model === 'part' && mapped.pk === pk)) {
          fail('existing_part_not_used', 404)
        }
        await existing.fence()
        const result = await existing.part(pk)
        await existing.fence()
        return result
      },
    )
    // Targeted read-only lookup for specific mapped record keys at a known batch revision.
    scope.post<{ Body: RecordExistingLookupRequestDto }>(
      '/api/v1/batches/:id/records/existing/lookup',
      {
        schema: {
          body: schemas.RecordExistingLookupRequest,
          response: { 200: schemas.RecordExistingValues },
        },
      },
      async (request) => {
        const id = pathId(request)
        if (!configured) {
          fail('setup_required', 503)
        }
        if (!existing) {
          fail('target_unavailable', 503)
        }
        const body = request.body
        const projection = await read(id)
        if (projection.revision !== body.revision) {
          fail('revision_conflict', 409)
        }
        const selected = resolveMappedRecords(projection, body.keys)
        await existing.fence()
        const result = await existing.read(selected)
        await existing.fence()
        return result
      },
    )
  })
}
