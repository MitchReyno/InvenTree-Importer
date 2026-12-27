import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { grantCapture, grantCaptureRead } from '#/capture/grants.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { captureService } from '#/capture/capture.service.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { mediaService } from '#/media/media.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { grantFoundation, grantProjection } from '#/operations/grants.ts'
import { isolatedDatabase, seedAuthority } from './database.ts'

/** A purpose `grantMedia` accepts. */
export type MediaRolePurpose =
  'api' | 'decoder' | 'apply' | 'processing' | 'processing-reader' | 'gc'

/** A grant applied around `grantMedia`, in the order the caller lists. */
export type MediaRoleGrant = 'foundation' | 'capture' | 'projection' | 'capture-read'

export interface MediaRoleRequest {
  purpose: MediaRolePurpose
  connectionLimit: number
  /** Grants applied before `grantMedia`. */
  before?: readonly MediaRoleGrant[]
  /** Grants applied after `grantMedia`. */
  after?: readonly MediaRoleGrant[]
}

export interface MediaWorldRole {
  purpose: MediaRolePurpose
  name: string
  url: string
}

export interface MediaWorldOptions {
  /** Prefix passed to `mkdtemp`, so a leaked directory names the test that made it. */
  directoryPrefix: string
  /** Single path segment under the temp root for the blob store. Absent means the root. */
  blobDirectory?: string
  roles?: readonly MediaRoleRequest[]
}

const ROLE_NAME = /^intake_[a-z0-9_]{1,55}$/

/**
 * An isolated database, blob store and capture binding for a media test.
 * The caller ends every pool it opened on a role before `close()`. `close()`
 * drops those roles, then the database and the directory.
 */
export async function mediaWorld(options: MediaWorldOptions) {
  if (options.blobDirectory !== undefined && !/^[a-z0-9-]+$/.test(options.blobDirectory)) {
    throw new Error('invalid_media_blob_directory')
  }
  // TODO(#1460): the database is not disposed when making the directory fails.
  const db = await isolatedDatabase()
  const root = await realpath(await mkdtemp(join(tmpdir(), options.directoryPrefix)))
  const roles: MediaWorldRole[] = []
  try {
    const identity = await seedAuthority(db.pool)
    const binding: CaptureBinding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    const storeRoot = options.blobDirectory === undefined ? root : join(root, options.blobDirectory)
    const store = await BlobStore.initialize(storeRoot, await readMediaStoreIdentity(db.pool))
    for (const request of options.roles ?? []) {
      roles.push(await openMediaRole(db.pool, db.url, request))
    }
    const capture = captureService(db.pool, binding)
    const media = mediaService(db.pool, binding, store)

    function role(index: number) {
      const created = roles[index]
      if (created === undefined) {
        throw new Error('missing_media_role')
      }
      return created
    }

    return {
      db,
      root,
      storeRoot,
      store,
      identity,
      binding,
      capture,
      media,
      roles,
      role,
      async close() {
        let failure: unknown
        failure = await remember(failure, () => dropMediaRoles(db.pool, roles))
        failure = await remember(failure, () => db.dispose())
        failure = await remember(failure, () => rm(root, { recursive: true, force: true }))
        if (failure) {
          throw failure
        }
      },
    }
  } catch (error) {
    await dropMediaRoles(db.pool, roles).catch(() => undefined)
    await db.dispose().catch(() => undefined)
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

/** A restricted login on an existing media database. The caller ends its pools, then drops it. */
export async function openMediaRole(pool: Pool, databaseUrl: string, request: MediaRoleRequest) {
  if (!Number.isInteger(request.connectionLimit) || request.connectionLimit < 1) {
    throw new Error('invalid_media_role_connection_limit')
  }
  const name = `intake_${request.purpose.replaceAll('-', '_')}_${randomUUID().replaceAll('-', '')}`
  if (!ROLE_NAME.test(name)) {
    throw new Error('invalid_runtime_role')
  }
  const login = new URL(databaseUrl)
  const password = randomUUID()
  await pool.query(
    `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${request.connectionLimit}`,
  )
  login.username = name
  login.password = password
  const created = { purpose: request.purpose, name, url: login.toString() }
  try {
    for (const grant of request.before ?? []) {
      await applyGrant(pool, name, grant)
    }
    await grantMedia(pool, name, request.purpose)
    for (const grant of request.after ?? []) {
      await applyGrant(pool, name, grant)
    }
    return created
  } catch (error) {
    await dropMediaRoles(pool, [created]).catch(() => undefined)
    throw error
  }
}

async function applyGrant(pool: Pool, role: string, grant: MediaRoleGrant) {
  switch (grant) {
    case 'foundation':
      await grantFoundation(pool, role)
      return
    case 'capture':
      await grantCapture(pool, role)
      return
    case 'projection':
      await grantProjection(pool, role)
      return
    case 'capture-read':
      await grantCaptureRead(pool, role)
      return
  }
}

export async function dropMediaRoles(pool: Pool, roles: readonly MediaWorldRole[]) {
  let failure: unknown
  for (const role of roles) {
    if (!ROLE_NAME.test(role.name)) {
      failure = failure ?? new Error('invalid_runtime_role')
      continue
    }
    failure = await remember(failure, () =>
      pool.query(`DROP OWNED BY ${role.name}`).then(() => undefined),
    )
    failure = await remember(failure, () =>
      pool.query(`DROP ROLE ${role.name}`).then(() => undefined),
    )
  }
  if (failure) {
    throw failure
  }
}

async function remember(failure: unknown, step: () => Promise<void>) {
  try {
    await step()
  } catch (error) {
    return failure ?? error
  }
  return failure
}
