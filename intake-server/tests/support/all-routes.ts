import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { registerAgents } from '#/agents/routes.ts'
import { registerAttention } from '#/attention/routes.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { registerCapture } from '#/capture/routes.ts'
import { devConfig, processingConfig } from '#/config.ts'
import { registerHeader } from '#/header/routes.ts'
import { registerInventoryCredential } from '#/inventory/credential-routes.ts'
import { registerLive } from '#/live/routes.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { registerMediaRoutes } from '#/media/routes.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { registerRecords } from '#/records/routes.ts'
import { registerManual } from '#/review/routes.ts'

const unused = () => {
  throw new Error('route_registration_only')
}

/**
 * Each registration `main.ts` makes, by name. `pool` and `read` stand in for what a request
 * would use: the database, and the reads a module is given.
 */
export function registrations(
  app: FastifyInstance,
  {
    config = devConfig({}),
    pool = fakePool([]).pool,
    read = unused,
  }: { config?: ReturnType<typeof devConfig>; pool?: Pool; read?: () => never } = {},
): Record<string, () => void> {
  const processing = processingConfig(config, {})
  return {
    registerReadiness: () => registerReadiness(app, pool, config, true, undefined),
    registerLive: () => registerLive(app, pool, config, undefined),
    registerCapture: () => registerCapture(app, pool, config),
    registerProcessing: () => registerProcessing(app, pool, processing, lockCaptureForEdit, read),
    registerAgents: () => registerAgents(app, pool, processing, read, {} as never),
    registerHeader: () =>
      registerHeader(
        app,
        config,
        Object.assign(() => read(), { check: read }),
        read,
      ),
    registerInventoryCredential: () =>
      registerInventoryCredential(app, {
        secretsDir: undefined,
        target: {} as never,
        fence: read,
        changed: read,
      }),
    registerMediaRoutes: () => registerMediaRoutes(app, pool, config, {} as BlobStore),
    registerAttention: () => registerAttention(app, config, read),
    registerRecords: () => registerRecords(app, config, read),
    registerManual: () =>
      registerManual(app, pool, config, undefined, undefined, processing, {}, undefined),
  }
}
