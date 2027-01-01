import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256 } from '#/digest.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { backupArchive, type ArchiveConfig } from '#/operations/archive.service.ts'
import { expectedMigrations } from '#/operations/compatibility.service.ts'
import type { PgTools } from '#/operations/pg-tools.ts'

export const STORE_ID = testId('b', 1)
export const SOURCE_URL = 'postgresql://op:secret@127.0.0.1/intake_dev'
export const FRESH_URL = 'postgresql://op:secret@127.0.0.1/intake_restore_one'
export const DUMP = Buffer.from('a custom-format dump')
export const DISABLED = {
  enabled: false,
  deploymentId: testId('b', 2),
  epoch: testId('b', 3),
  targetId: testId('b', 4),
  contextId: testId('b', 5),
  origin: 'http://127.0.0.1:8000',
  continuity: 'kept',
  build: 'bench-effects/4',
  capability: 'owned-fake-effects/4',
}

export const hex = (bytes: Buffer) => sha256(bytes).toString('hex')
export const writeActivation = (gate: string, value: unknown) =>
  writeFile(join(gate, 'activation.json'), JSON.stringify(value), { mode: 0o600 })

export interface ArchiveDatabase {
  name?: string
  /** Its `media_blob` rows, by digest. */
  blobs?: { digest: string; size: string }[]
  /** Digests something still uses. */
  referenced?: string[]
  relations?: string[]
  migrations?: { name: string; sha256: string }[]
  store?: string
  /** Fails any statement naming this. */
  refuses?: string
}

/** A migrated database holding `blobs`, as the archive reads it. */
export async function archiveDatabase({
  name = 'intake_dev',
  blobs = [],
  referenced = [],
  relations = ['public.media_blob', 'dbos.workflow_status'],
  migrations,
  store = STORE_ID,
  refuses,
}: ArchiveDatabase = {}) {
  const applied = migrations ?? (await expectedMigrations())
  const rows = [...blobs].sort((a, b) => (a.digest < b.digest ? -1 : 1))
  const routes: Route[] = [
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|LOCK TABLE)/, reply: () => [] },
    { match: /advisory_xact_lock/, reply: () => [] },
    { match: 'current_database() AS name', reply: () => [{ name }] },
    { match: 'AS relation', reply: () => relations.map((relation) => ({ relation })) },
    { match: 'SELECT count(*)', reply: () => [{ count: String(relations.length) }] },
    { match: 'FROM public.schema_migration', reply: () => applied },
    { match: 'FROM public.media_store_identity', reply: () => [{ store_id: store }] },
    {
      match: 'FROM public.media_blob',
      reply: ([after, limit]) =>
        rows
          .filter((row) => row.digest > (after as Buffer).toString('hex'))
          .slice(0, limit as number)
          .map((row) => ({ ...row, digest: Buffer.from(row.digest, 'hex') })),
    },
    {
      match: 'AS referenced',
      reply: ([digest]) => [
        { referenced: referenced.includes((digest as Buffer).toString('hex')) },
      ],
    },
    { match: 'pg_export_snapshot', reply: () => [{ snapshot: '00000003-0000001B-1' }] },
    { match: 'UPDATE public.history_identity', reply: () => [] },
    { match: /^delete from "access_(login|session)"$/, reply: () => [] },
    { match: /credential_owner/i, reply: () => [] },
  ]
  const refusal: Route[] = refuses
    ? [
        {
          match: refuses,
          reply: () => {
            throw new Error(`refused: ${refuses}`)
          },
        },
      ]
    : []
  const fake = fakePool([...refusal, ...routes])
  const ran = (text: string) => fake.queries.findIndex((query) => query.text.startsWith(text))
  return { ...fake, ran }
}

/** A disabled gate, a blob store holding `files`, and what the tools were asked to do. */
export async function archiveWorld(t: TestHooks, files: Buffer[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archive-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const gate = join(root, 'gate')
  await mkdir(join(gate, 'witnesses'), { recursive: true, mode: 0o700 })
  await writeActivation(gate, DISABLED)
  const blobRoot = join(root, 'store')
  await mkdir(blobRoot, { mode: 0o700 })
  const store = await BlobStore.initialize(blobRoot, STORE_ID)
  const { pool } = await archiveDatabase()
  const client = await pool.connect()
  const blobs: { digest: string; size: string }[] = []
  for (const bytes of files) {
    blobs.push(await store.publish(client, bytes))
  }
  const asked: unknown[][] = []
  const tools: PgTools = {
    dump: async (...given) => {
      asked.push(['dump', ...given])
      await writeFile(given[2], DUMP, { mode: 0o600 })
    },
    restore: async (...given) => {
      asked.push(['restore', ...given])
    },
  }
  const config: ArchiveConfig = {
    databaseUrl: SOURCE_URL,
    schedulerDatabaseUrl: SOURCE_URL,
    gateRoot: gate,
    blobRoot,
    archive: join(root, 'archive'),
  }
  const fresh: ArchiveConfig = {
    ...config,
    databaseUrl: FRESH_URL,
    schedulerDatabaseUrl: FRESH_URL,
    blobRoot: join(root, 'restored'),
  }
  const blobFile = (digest: string) => join(blobRoot, 'objects', digest.slice(0, 2), digest)
  return { root, gate, blobs, asked, tools, config, fresh, blobFile }
}
export const PHOTOS = [Buffer.from('first photo'), Buffer.from('second photo')]

/** An archive of two photos, ready to restore. */
export async function archived(t: TestHooks) {
  const made = await archiveWorld(t, PHOTOS)
  const { pool } = await archiveDatabase({ blobs: made.blobs })
  await backupArchive(pool, made.config, made.tools)
  made.asked.length = 0
  const empty = (change: ArchiveDatabase = {}) =>
    archiveDatabase({ name: 'intake_restore_one', relations: [], ...change })
  return { ...made, empty }
}
