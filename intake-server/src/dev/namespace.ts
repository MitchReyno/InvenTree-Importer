import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { seedAuthority, type AuthorityOptions } from './seed-authority.ts'
import { provisionLogin, type LoginPurpose } from './logins.ts'
import type { RetainedDatabase } from './retained-database.ts'

/** What every new development app keeps, whichever InvenTree it uses. */
export async function provisionNamespace(
  db: RetainedDatabase,
  root: string,
  authority: AuthorityOptions,
) {
  const identity = await seedAuthority(db.pool, authority)
  const blobRoot = join(root, 'retained/blobs')
  await BlobStore.initialize(blobRoot, await readMediaStoreIdentity(db.pool))

  const login = (purpose: LoginPurpose) => provisionLogin(db.pool, db.url, purpose)

  return {
    databaseName: db.name,
    identity,
    apiUrl: await login('api'),
    processingUrl: await login('processing'),
    mediaUrl: await login('media'),
    schedulerUrl: await login('scheduler'),
    blobRoot,
    channelSecret: registerSecret(randomBytes(32).toString('hex'), 'channel secret'),
  }
}
