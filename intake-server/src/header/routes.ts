import type { Clock } from '#/time/clock.ts'
import { forReadLevel } from '#/api/read-level.ts'
import type { FastifyInstance } from 'fastify'
import {
  schemas,
  type ConnectionStatusDto,
  type HeaderWorkDto,
  type HeaderWorkQueryDto,
} from '@invimport/contracts'
import { readModelError } from '#/api/errors.ts'
import { bootstrap, type DevConfig } from '#/config.ts'
import { connectionStatus, type ConnectionStatusReader } from './connection.ts'
import { fail } from '#/capture/model.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/** Older clients validate a closed response schema. Only callers opting in receive the root observation. */
function formatObservation(result: ConnectionStatusDto, format: unknown) {
  if (format === '2') {
    return result
  }
  const target = { ...result.target }
  delete target.root_responded
  return { ...result, target }
}

/** An unexpected failure reading the header's observations; the original error is its cause. */
class HeaderReadFailed extends IntakeError {
  readonly code = 'header_read_failed'
}

export function registerHeader(
  app: FastifyInstance,
  config: DevConfig,
  /** Reads and forced checks; resetting belongs to whoever changes the token. */
  connection: (() => Promise<ConnectionStatusDto>) & Pick<ConnectionStatusReader, 'check'>,
  work: (batchId?: string) => Promise<HeaderWorkDto>,
  clock: Pick<Clock, 'epochMs' | 'now'>,
) {
  const configured = bootstrap(config).status === 'configured'
  const unconfigured = connectionStatus(config, undefined, undefined, undefined, undefined, clock)
  app.register(async (scope) => {
    scope.setErrorHandler(
      readModelError(
        'Header observation is unavailable.',
        (cause) => new HeaderReadFailed('header_read_failed', { cause }),
      ),
    )
    scope.get(
      '/api/v1/connection-status',
      { schema: { response: { 200: schemas.ConnectionStatus } } },
      async (request) =>
        formatObservation(
          await (configured ? connection() : unconfigured()),
          request.headers['x-intake-health-format'],
        ),
    )
    // A command, not a GET flag, so a cache refetch can never force probes.
    scope.post(
      '/api/v1/connection-status/check',
      { schema: { response: { 200: schemas.ConnectionStatus } } },
      async (request) =>
        formatObservation(
          await (configured ? connection.check() : unconfigured()),
          request.headers['x-intake-health-format'],
        ),
    )
    scope.get<{ Querystring: HeaderWorkQueryDto }>(
      '/api/v1/header-work',
      { schema: { querystring: schemas.HeaderWorkQuery, response: { 200: schemas.HeaderWork } } },
      (request) => {
        if (!configured) {
          fail('setup_required', 503)
        }
        return work(request.query.batch_id).then((value) => forReadLevel(request.headers, value))
      },
    )
  })
}
