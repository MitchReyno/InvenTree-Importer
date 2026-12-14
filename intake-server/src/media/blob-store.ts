import { bindMediaStore } from './store-binding.ts'
import { MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { MEDIA_LIMITS } from '@invimport/media-decoder/protocol'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import type { PoolClient } from 'pg'
import { sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/** Bytes on disk that no longer match their digest: a positive, permanent mismatch. */
export class BlobCorruptError extends IntakeError {
  readonly code = 'blob_corrupt'
}

export const MAX_UPLOAD_BYTES = MEDIA_SOURCE_MAX_BYTES
/** Uploads are bounded at the route; decoded previews may be larger than any upload. */
export const MAX_BLOB_BYTES = Math.max(MAX_UPLOAD_BYTES, MEDIA_LIMITS.outputBytes)
export const MIN_GC_AGE_MS = 24 * 60 * 60 * 1000
const DIGEST = /^[a-f0-9]{64}$/

export interface RetainedBlob {
  digest: string
  size: string
}

function checkedDigest(digest: string) {
  if (digest.length !== 64 || !DIGEST.test(digest)) {
    throw new Error('invalid_blob_digest')
  }
  return digest
}

function digestLockKey(digest: string) {
  return createHash('sha256')
    .update(`bench-intake-blob/1:${checkedDigest(digest)}`)
    .digest()
    .readBigInt64BE()
}

/** PostgreSQL exposes a bigint advisory key as two unsigned OID coordinates. */
export function blobLockCoordinates(digest: string) {
  const key = BigInt.asUintN(64, digestLockKey(digest))
  return {
    classId: (key >> 32n).toString(),
    objectId: (key & 0xffffffffn).toString(),
  }
}

/** Publication and GC retain this transaction lock through their DB decision. */
export async function lockBlob(client: PoolClient, digest: string) {
  await executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(${digestLockKey(digest).toString()}::bigint)`,
    ),
  )
}

/** Takes the blob's lock only if it is free now; see `lockBlob`. */
export async function tryLockBlob(client: PoolClient, digest: string) {
  const rows = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_xact_lock($1::bigint) AS locked',
    [digestLockKey(digest).toString()],
  )
  return rows.rows[0]?.locked === true
}

async function syncDirectory(path: string) {
  const directory = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function privateDirectory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') {
      throw error
    }
  })
  const stat = await lstat(path)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  ) {
    throw new Error('unsafe_blob_directory')
  }
}

const MAX_VERIFIED_ENTRIES = 2048

type VerifiedFileStat = {
  dev: bigint
  ino: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
}

function sameFileStat(a: VerifiedFileStat, b: VerifiedFileStat): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

/** Private local immutable bytes. Paths never leave this module or become public IDs. */
export class BlobStore {
  private readonly verified = new Map<string, VerifiedFileStat>()

  private constructor(private readonly root: string) {}

  static async initialize(configuredRoot: string, storeId: string) {
    const root = resolve(configuredRoot)
    await privateDirectory(root)
    if ((await realpath(root)) !== root) {
      throw new Error('symlink_blob_root')
    }
    await syncDirectory(dirname(root))
    await bindMediaStore(root, storeId)
    await syncDirectory(root)
    await privateDirectory(join(root, 'staging'))
    await privateDirectory(join(root, 'objects'))
    await syncDirectory(root)
    return new BlobStore(root)
  }

  private async directory(digest: string) {
    const directory = join(this.root, 'objects', checkedDigest(digest).slice(0, 2))
    await privateDirectory(directory)
    await syncDirectory(join(this.root, 'objects'))
    return directory
  }

  /** Caller commits its receipt while retaining the digest lock acquired here. */
  async publish(client: PoolClient, bytes: Buffer): Promise<RetainedBlob> {
    if (!bytes.length || bytes.length > MAX_BLOB_BYTES) {
      throw new Error('upload_byte_limit')
    }
    const digest = createHash('sha256').update(bytes).digest('hex')
    await lockBlob(client, digest)
    const directory = await this.directory(digest)
    const destination = join(directory, digest)
    const staging = join(this.root, 'staging', randomUUID())
    try {
      const file = await open(staging, 'wx', 0o600)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      await link(staging, destination).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
        // Deduplication adopts only exact existing durable bytes, never a path match.
        const existing = await this.read(digest)
        if (!existing.equals(bytes)) {
          throw new Error('blob_collision_or_corruption')
        }
      })
      await syncDirectory(directory)
    } finally {
      await unlink(staging).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      })
      await syncDirectory(join(this.root, 'staging'))
    }
    return { digest, size: String(bytes.length) }
  }

  /** Whether the blob's file is present, without reading or checking it. */
  async has(digest: string): Promise<boolean> {
    checkedDigest(digest)
    try {
      await lstat(join(this.root, 'objects', digest.slice(0, 2), digest))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }
      throw error
    }
  }

  private recordVerified(digest: string, stat: VerifiedFileStat) {
    if (this.verified.size >= MAX_VERIFIED_ENTRIES && !this.verified.has(digest)) {
      const oldest = this.verified.keys().next().value
      if (oldest !== undefined) {
        this.verified.delete(oldest)
      }
    }
    this.verified.set(digest, stat)
  }

  private async openSafeBlob(digest: string) {
    checkedDigest(digest)
    const directory = join(this.root, 'objects', digest.slice(0, 2))
    const stat = await lstat(directory)
    const wrongOwner = typeof process.getuid === 'function' && stat.uid !== process.getuid()
    if (wrongOwner || !stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
      throw new Error('unsafe_blob_directory')
    }
    const file = await open(join(directory, digest), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const metadata = await file.stat({ bigint: true })
      const wrongFileOwner =
        typeof process.getuid === 'function' && metadata.uid !== BigInt(process.getuid())
      if (
        !metadata.isFile() ||
        wrongFileOwner ||
        (metadata.mode & 0o077n) !== 0n ||
        metadata.size <= 0n ||
        metadata.size > BigInt(MAX_BLOB_BYTES)
      ) {
        throw new Error('unsafe_blob_file')
      }
      const fingerprint: VerifiedFileStat = {
        dev: metadata.dev,
        ino: metadata.ino,
        size: metadata.size,
        mtimeNs: metadata.mtimeNs,
        ctimeNs: metadata.ctimeNs,
      }
      return { file, fingerprint }
    } catch (error) {
      await file.close()
      throw error
    }
  }

  /**
   * Verifies that the blob file exists, satisfies safety checks and matches its digest.
   * Reuses a prior verification only when the open file descriptor has the exact same
   * device, inode, size, mtime and ctime; otherwise reads and hashes the bytes.
   */
  async verify(digest: string): Promise<{ reusedVerification: boolean }> {
    const { file, fingerprint } = await this.openSafeBlob(digest)
    try {
      const cached = this.verified.get(digest)
      if (cached && sameFileStat(cached, fingerprint)) {
        return { reusedVerification: true }
      }
      const bytes = await file.readFile()
      if (createHash('sha256').update(bytes).digest('hex') !== digest) {
        this.verified.delete(digest)
        throw new BlobCorruptError('blob_corrupt')
      }
      this.recordVerified(digest, fingerprint)
      return { reusedVerification: false }
    } finally {
      await file.close()
    }
  }

  async read(digest: string): Promise<Buffer> {
    const { file, fingerprint } = await this.openSafeBlob(digest)
    try {
      const bytes = await file.readFile()
      if (createHash('sha256').update(bytes).digest('hex') !== digest) {
        this.verified.delete(digest)
        throw new BlobCorruptError('blob_corrupt')
      }
      this.recordVerified(digest, fingerprint)
      return bytes
    } finally {
      await file.close()
    }
  }

  /** Explicit maintenance only. Positive reference/pin query belongs to media repository. */
  async collect(
    client: PoolClient,
    digest: string,
    olderThan: Date,
    referenced: (client: PoolClient, digest: string) => Promise<boolean>,
  ): Promise<boolean> {
    checkedDigest(digest)
    if (!Number.isFinite(olderThan.getTime()) || olderThan.getTime() > Date.now() - MIN_GC_AGE_MS) {
      throw new Error('unsafe_gc_age')
    }
    await lockBlob(client, digest)
    if (await referenced(client, digest)) {
      return false
    }
    const directory = await this.directory(digest)
    const path = join(directory, digest)
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (!stat) {
      return false
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('unsafe_blob_file')
    }
    if (stat.mtimeMs >= olderThan.getTime()) {
      return false
    }
    this.verified.delete(digest)
    await unlink(path)
    await syncDirectory(directory)
    return true
  }
}
