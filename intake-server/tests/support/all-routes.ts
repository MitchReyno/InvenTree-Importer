import type { Pool } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { devConfig, processingConfig } from '#/config.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { WebParts } from '#/web-routes.ts'

/**
 * Parts with which `registerWeb` leaves no route out. Nothing stands behind them but `pool`, so a
 * request gets no further than its first statement.
 */
export function everyRoute({
  config = devConfig({}),
  pool = fakePool([]).pool,
}: { config?: ReturnType<typeof devConfig>; pool?: Pool } = {}): WebParts {
  return {
    config,
    processing: processingConfig(config, {}),
    database: { pool, projection: pool, health: pool, historyId: undefined },
    signIn: undefined,
    deploymentId: undefined,
    readOrigin: undefined,
    media: { store: {} as BlobStore },
    reads: {},
    readToken: { secretsDir: undefined, target: {} as never },
    credentials: {} as never,
    background: undefined,
    orders: false,
  }
}
