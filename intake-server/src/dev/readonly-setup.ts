import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { isolatedDatabase, seedAuthority } from '../../tests/support/database.ts'
import { grantAccess } from '#/access/grants.ts'
import { grantFoundation, grantProjection } from '#/operations/grants.ts'
import { grantCapture, grantCaptureRead } from '#/capture/grants.ts'
import { grantManual } from '#/review/grants.ts'
import { grantMedia } from '#/media/grants.ts'
import { grantProcessing, reportProcessingGrant } from '#/processing/grants.ts'
import { generatePassword, registerSecret, rolePasswordSql } from '#/redaction/secrets.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { LocalDevState, ReadOnlyDevState } from './state.ts'
import type { DevelopmentTarget } from './target.ts'
import { WEB_CONNECTION_LIMIT } from './connection-limit.ts'

type ReadTarget = Extract<DevelopmentTarget, { kind: 'read-only' | 'local-inventree' }>

/** Provision only local app authority. No target token, network read or apply deployment. */
export async function readonlyState(
  root: string,
  target: ReadTarget,
  instanceId: string | undefined,
): Promise<ReadOnlyDevState | LocalDevState> {
  const db = await isolatedDatabase({ retainedDev: true })
  try {
    const identity = await seedAuthority(db.pool, {
      profile: 'protected-read-only',
      // A reset local instance is a different target context.
      contextHash: createHash('sha256')
        .update(JSON.stringify(target.kind === 'local-inventree' ? { target, instanceId } : target))
        .digest(),
    })
    const blobRoot = join(root, 'retained/blobs')
    await BlobStore.initialize(blobRoot, await readMediaStoreIdentity(db.pool))

    async function role(purpose: 'api' | 'processing' | 'media' | 'scheduler') {
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      const password = generatePassword()
      await db.pool.query(
        `CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${purpose === 'api' ? WEB_CONNECTION_LIMIT : 6}; ${rolePasswordSql(name, password)}`,
      )
      if (purpose === 'scheduler') {
        await db.pool.query(`GRANT CREATE ON DATABASE ${db.name} TO ${name}`)
      } else if (purpose === 'api') {
        await grantFoundation(db.pool, name)
        await grantAccess(db.pool, name)
        await grantCapture(db.pool, name)
        await grantManual(db.pool, name, 'api')
        await grantMedia(db.pool, name, 'api')
        await grantProcessing(db.pool, name)
      } else if (purpose === 'processing') {
        reportProcessingGrant(name, await grantProcessing(db.pool, name, 'runner'))
      } else {
        await grantMedia(db.pool, name, 'decoder')
        await grantProjection(db.pool, name)
        await grantCaptureRead(db.pool, name)
        await db.pool.query(`GRANT UPDATE(revision) ON media_batch TO ${name}`)
      }
      const url = new URL(db.url)
      url.username = name
      url.password = password
      return url.toString()
    }

    const common = {
      databaseName: db.name,
      identity,
      apiUrl: await role('api'),
      processingUrl: await role('processing'),
      mediaUrl: await role('media'),
      schedulerUrl: await role('scheduler'),
      blobRoot,
      channelSecret: registerSecret(randomBytes(32).toString('hex'), 'channel secret'),
    }
    if (target.kind === 'local-inventree') {
      if (!instanceId) {
        throw new Error('local_inventree_instance_required')
      }
      return { version: 3, instanceId, target, ...common }
    }
    return { version: 2, target, ...common }
  } finally {
    await db.close()
  }
}
