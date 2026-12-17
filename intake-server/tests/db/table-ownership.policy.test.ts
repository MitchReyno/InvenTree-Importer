import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { fileURLToPath } from 'node:url'
import ownership from '../../../tooling/data-layer/ownership.cjs'

// Best effort, not a proof: it does not see tests and scripts, SQL built at run time, the tables
// a trigger touches, or table-free effects such as advisory locks. Review covers those.
describe('table-ownership', () => {
  type Input = Parameters<typeof ownership.analyse>[0]
  type Map = Input['map']

  const BASE_MIGRATION = `
CREATE TABLE capture_batch (id uuid PRIMARY KEY);
CREATE TABLE review_note (id uuid PRIMARY KEY, batch_id uuid NOT NULL REFERENCES capture_batch(id));
CREATE FUNCTION review_note_count(batch uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM review_note WHERE batch_id = batch
$$;
CREATE FUNCTION capture_touch(batch uuid) RETURNS void LANGUAGE sql AS $fn$
  UPDATE capture_batch SET id = id WHERE id = batch
$fn$;
`

  const BASE_FILES: Record<string, string> = {
    'src/capture/schema.ts': `import { pgTable, uuid } from 'drizzle-orm/pg-core'
export const captureBatches = pgTable('capture_batch', { id: uuid('id').primaryKey() })
`,
    'src/capture/batches.repository.ts': `import { eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { captureBatches } from './schema.ts'
export async function readBatch(db: any, id: string) {
  return db.select().from(captureBatches).where(eq(captureBatches.id, id))
}
export async function lockBatch(client: PoolClient, id: string) {
  await client.query('SELECT id FROM capture_batch WHERE id=$1 FOR UPDATE', [id])
}
`,
    'src/review/notes.repository.ts': `import type { PoolClient } from 'pg'
export async function addNote(client: PoolClient, id: string, batchId: string) {
  await client.query('INSERT INTO review_note(id,batch_id) VALUES($1,$2)', [id, batchId])
}
`,
    'src/review/grants.ts': `export const grants = 'GRANT SELECT ON capture_batch, review_note TO intake_reader'
`,
  }

  const BASE_MAP: Map = {
    owners: { capture: { tables: ['capture_batch'] }, review: { tables: ['review_note'] } },
    functions: {},
    exempt: [],
    fragments: [],
    joined: [],
  }

  function fixture(
    change: { files?: Record<string, string>; migration?: string; map?: Partial<Map> } = {},
  ): Input {
    return {
      files: new globalThis.Map(Object.entries({ ...BASE_FILES, ...change.files })),
      migrations: new globalThis.Map([
        ['0001_base.sql', BASE_MIGRATION + (change.migration ?? '')],
      ]),
      map: structuredClone({ ...BASE_MAP, ...change.map }),
    }
  }

  function failures(input: Input) {
    return ownership.analyse(input).failures
  }

  function kinds(input: Input) {
    return failures(input).map((failure) => failure.kind)
  }

  /** The fingerprint of the one unlisted statement in a file, read from the failure it causes. */
  function fingerprintIn(input: Input, file: string) {
    const found = failures(input).filter(
      (failure) => failure.kind === 'unlisted-statement' && failure.file === file,
    )
    assert.strictEqual(found.length, 1, `one unlisted statement in ${file}`)
    return found[0]!.fingerprint!
  }

  const SUMMARY = 'src/review/summary.ts'

  test('the fixture tree on its own passes', () => {
    assert.deepEqual(failures(fixture()), [])
  })

  test('a table with no owner fails; giving it one passes', () => {
    const migration = 'CREATE TABLE review_tag (id uuid PRIMARY KEY);'
    assert.deepEqual(kinds(fixture({ migration })), ['unmapped-relation'])
    const owners = { ...BASE_MAP.owners, review: { tables: ['review_note', 'review_tag'] } }
    assert.deepEqual(kinds(fixture({ migration, map: { owners } })), [])
  })

  test('an owner naming a table no migration creates fails; dropping it passes', () => {
    const owners = { ...BASE_MAP.owners, review: { tables: ['review_gone', 'review_note'] } }
    assert.deepEqual(kinds(fixture({ map: { owners } })), ['stale-owner'])
    assert.deepEqual(kinds(fixture({ map: { owners: BASE_MAP.owners } })), [])
  })

  test("a read of another owner's table fails; the owner's own repository may read it", () => {
    const statement = `await client.query('SELECT id FROM capture_batch WHERE id=$1', [id])`
    const read = failures(
      fixture({
        files: { [SUMMARY]: `export async function f(client: any, id: string) { ${statement} }\n` },
      }),
    )
    assert.deepEqual(
      read.map((failure) => [failure.kind, failure.owner, failure.access]),
      [['unlisted-statement', 'capture', 'read']],
    )
    const own = `export async function f(client: any, id: string) { ${statement} }\n`
    assert.deepEqual(kinds(fixture({ files: { 'src/capture/reads.repository.ts': own } })), [])
  })

  test("a write to another owner's table fails, in a plain file or another module's repository", () => {
    const write = `export async function f(client: any) { await client.query('UPDATE capture_batch SET id=$1', ['x']) }\n`
    for (const file of [SUMMARY, 'src/review/batches.repository.ts']) {
      assert.deepEqual(
        failures(fixture({ files: { [file]: write } })).map((failure) => [
          failure.kind,
          failure.access,
        ]),
        [['unlisted-statement', 'write']],
        file,
      )
    }
    assert.deepEqual(kinds(fixture({ files: { 'src/capture/writes.repository.ts': write } })), [])
  })

  test("a value import of another owner's table constant fails; a type-only import passes", () => {
    const valueImport = `import { captureBatches } from '../capture/schema.ts'
export const columns = Object.keys(captureBatches)
`
    // The constant's use is itself a statement on capture_batch outside capture.
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: valueImport } })).sort(), [
      'foreign-constant',
      'unlisted-statement',
    ])
    const typeImport = `import type { captureBatches } from '../capture/schema.ts'
export type Batch = typeof captureBatches.$inferSelect
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: typeImport } })), [])
    const inlineType = `import { type captureBatches } from '../capture/schema.ts'
export type Batch = typeof captureBatches.$inferSelect
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: inlineType } })), [])
  })

  test("a value import of another module's repository fails; a type-only import passes", () => {
    const valueImport = `import { lockBatch } from '#/media/batches.repository.ts'
export const lock = lockBatch
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: valueImport } })), ['foreign-repository'])
    const typeImport = `import type { lockBatch } from '#/media/batches.repository.ts'
export type Lock = typeof lockBatch
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: typeImport } })), [])
  })

  test('a statement in a schema file fails', () => {
    const schema = `${BASE_FILES['src/capture/schema.ts']}export const count = 'SELECT count(*) FROM capture_batch'\n`
    assert.deepEqual(kinds(fixture({ files: { 'src/capture/schema.ts': schema } })), [
      'schema-statement',
    ])
  })

  test('a grant naming any table needs no entry', () => {
    const grants = `export const more = 'REVOKE ALL ON review_note FROM PUBLIC; GRANT UPDATE ON capture_batch TO intake_writer'\n`
    assert.deepEqual(kinds(fixture({ files: { 'src/review/more-grants.ts': grants } })), [])
  })

  test('the map takes no legacy list and no migrated-modules list', () => {
    // The keys are gone from the map's type too, so the fixture adds them as a retained map would.
    for (const retired of ['legacy', 'migratedModules'])
      assert.deepEqual(kinds(fixture({ map: { [retired]: [] } as Partial<Map> })), ['retired-key'])
  })

  test('a statement no entry covers is described once, with what it reads and writes', () => {
    const file = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch') }\n`
    const input = fixture({ files: { [SUMMARY]: file } })
    assert.deepEqual(ownership.unlistedEntries(input), [
      {
        file: SUMMARY,
        fingerprint: fingerprintIn(input, SUMMARY),
        count: 1,
        access: 'read',
        reads: ['capture_batch'],
        writes: [],
      },
    ])
    assert.deepEqual(kinds(input), ['unlisted-statement'])
  })

  test('a listed joined read passes in a repository; a stale, single-owner or misplaced one fails', () => {
    const joinedRead = `export async function f(client: any) {
  await client.query('SELECT n.id FROM review_note n JOIN capture_batch b ON b.id=n.batch_id')
}
`
    const file = 'src/review/notes-by-batch.repository.ts'
    const input = fixture({ files: { [file]: joinedRead } })
    const fingerprint = fingerprintIn(input, file)
    const entry = {
      file,
      fingerprint,
      count: 1,
      tables: { capture_batch: 'capture', review_note: 'review' },
      access: 'read' as const,
    }
    assert.deepEqual(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: [entry] } })),
      [],
    )
    assert.deepEqual(kinds(fixture({ map: { joined: [entry] } })), ['joined-count'])
    const plain = fixture({ files: { [SUMMARY]: joinedRead } })
    const moved = { ...entry, file: SUMMARY, fingerprint: fingerprintIn(plain, SUMMARY) }
    assert.deepEqual(
      kinds(fixture({ files: { [SUMMARY]: joinedRead }, map: { joined: [moved] } })),
      ['joined-file'],
    )
    const single = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch') }\n`
    const singleFile = 'src/review/batches.repository.ts'
    const singleEntry = {
      ...entry,
      file: singleFile,
      fingerprint: fingerprintIn(fixture({ files: { [singleFile]: single } }), singleFile),
      tables: { capture_batch: 'capture' },
    }
    assert.deepEqual(
      kinds(fixture({ files: { [singleFile]: single }, map: { joined: [singleEntry] } })),
      ['joined-single'],
    )
    const wrongTables = { ...entry, tables: { review_note: 'review' } }
    assert.deepEqual(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: [wrongTables] } })),
      ['joined-mismatch'],
    )
  })

  test("a joined write lives in its written table's owner", () => {
    const write = `export async function f(client: any) {
  await client.query('INSERT INTO review_note(id,batch_id) SELECT $1, id FROM capture_batch WHERE id=$2', ['a', 'b'])
}
`
    const tables = { capture_batch: 'capture', review_note: 'review' }
    for (const [file, expected] of [
      ['src/review/copy.repository.ts', []],
      ['src/capture/copy.repository.ts', ['joined-write-owner']],
    ] as const) {
      const entry = {
        file,
        fingerprint: fingerprintIn(fixture({ files: { [file]: write } }), file),
        count: 1,
        tables,
        access: 'write' as const,
      }
      assert.deepEqual(
        kinds(fixture({ files: { [file]: write }, map: { joined: [entry] } })),
        expected,
        file,
      )
    }
  })

  test('a stale or miscounted exempt entry fails', () => {
    const lock = `export async function f(client: any, name: string) { await client.query(\`LOCK TABLE \${name} IN SHARE MODE\`) }\n`
    const file = 'src/review/archive.ts'
    const shape = ownership.analyse(fixture({ files: { [file]: lock } }))
    assert.deepEqual(shape.failures, [], 'a table-free statement needs no entry')
    const exemptFor = (count: number) => {
      // The exempt entry for a dynamic lock: its fingerprint is that of the only command in the file.
      const found = ownership.unlistedEntries(
        fixture({ files: { [file]: lock.replace('${name}', 'capture_batch') } }),
      )
      const fingerprint = found.length === 1 ? found[0]!.fingerprint : ''
      return [{ file, fingerprint, count, reason: 'test' }]
    }
    assert.deepEqual(
      kinds(
        fixture({
          files: { [file]: lock.replace('${name}', 'capture_batch') },
          map: { exempt: exemptFor(1) },
        }),
      ),
      [],
    )
    assert.deepEqual(kinds(fixture({ map: { exempt: exemptFor(1) } })), ['exempt-count'])
    assert.deepEqual(
      kinds(
        fixture({
          files: { [file]: lock.replace('${name}', 'capture_batch') },
          map: { exempt: exemptFor(2) },
        }),
      ),
      ['exempt-count'],
    )
    const twice = [...exemptFor(1), ...exemptFor(1)]
    assert.deepEqual(
      kinds(
        fixture({
          files: { [file]: lock.replace('${name}', 'capture_batch') },
          map: { exempt: twice },
        }),
      ),
      ['exempt-count'],
      'two entries cannot claim one statement',
    )
  })

  test('a stored function call takes the reads and writes of its functions entry', () => {
    const call = (sql: string) =>
      `export async function f(client: any) { await client.query('${sql}', ['x']) }\n`
    const reviewRepository = 'src/review/counts.repository.ts'
    const withFunctions = (files: Record<string, string>) => {
      const input = fixture({ files })
      return fixture({ files, map: { functions: ownership.generateFunctions(input) } })
    }
    // `SELECT f($1)` names no table, so review_note_count's read of review_note classifies it.
    assert.deepEqual(
      kinds(withFunctions({ [reviewRepository]: call('SELECT review_note_count($1)') })),
      [],
    )
    const fromCapture = failures(
      withFunctions({ 'src/capture/counts.repository.ts': call('SELECT review_note_count($1)') }),
    )
    assert.deepEqual(
      fromCapture.map((failure) => [failure.kind, failure.owner, failure.access]),
      [['unlisted-statement', 'review', 'read']],
    )
    // A function that writes makes the outer SELECT a write, owned by its write target.
    const touch = failures(withFunctions({ [reviewRepository]: call('SELECT capture_touch($1)') }))
    assert.deepEqual(
      touch.map((failure) => [failure.kind, failure.owner, failure.access]),
      [['unlisted-statement', 'capture', 'write']],
    )
    assert.deepEqual(
      kinds(withFunctions({ 'src/capture/touch.repository.ts': call('SELECT capture_touch($1)') })),
      [],
    )
    // A call over another owner's table makes the statement joined.
    const joined = failures(
      withFunctions({
        [reviewRepository]: call('SELECT review_note_count(b.id) FROM capture_batch b'),
      }),
    )
    assert.deepEqual(
      joined.map((failure) => [failure.kind, failure.owner]),
      [['unlisted-statement', 'capture, review']],
    )
    // A called function with no entry fails, and so does an entry that no longer matches.
    const files = { [reviewRepository]: call('SELECT review_note_count($1)') }
    assert.deepEqual(kinds(fixture({ files })), ['unmapped-function'])
    const functions = ownership.generateFunctions(fixture({ files }))
    const wrong = { review_note_count: { ...functions['review_note_count']!, reads: [] } }
    assert.deepEqual(kinds(fixture({ files, map: { functions: wrong } })), ['function-mismatch'])
    assert.deepEqual(kinds(fixture({ map: { functions } })), ['stale-function'])
  })

  test('a spliced SQL fragment needs a fragments edge; listing it passes', () => {
    const producer = `export function liveBatch(alias: string) {
  return \`EXISTS (SELECT 1 FROM capture_batch b WHERE b.id=\${alias}.batch_id)\`
}
`
    const consumer = `import { liveBatch } from '../capture/live.repository.ts'
export async function f(client: any) {
  await client.query(\`SELECT n.id FROM review_note n WHERE \${liveBatch('n')}\`)
}
`
    const files = {
      'src/capture/live.repository.ts': producer,
      'src/review/live.repository.ts': consumer,
    }
    const unlisted = kinds(fixture({ files }))
    assert.ok(unlisted.includes('fragment-unlisted'), unlisted.join(', '))
    assert.ok(unlisted.includes('foreign-repository'), unlisted.join(', '))
    const input = fixture({ files })
    const fragments = ownership.generateFragments(input)
    assert.deepEqual(
      fragments.map((entry) => [entry.producer.name, entry.consumers.map((edge) => edge.file)]),
      [['liveBatch', ['src/review/live.repository.ts']]],
    )
    const listed = failures(fixture({ files, map: { fragments } })).map((failure) => failure.kind)
    assert.ok(
      !listed.includes('fragment-unlisted') && !listed.includes('foreign-repository'),
      listed.join(', '),
    )
    assert.deepEqual(kinds(fixture({ map: { fragments } })), ['fragment-stale'])
  })

  test('a namespace import of a schema file is only for the database registry', () => {
    const namespace = `import * as capture from '../capture/schema.ts'
export const tables = capture
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: namespace } })), ['schema-namespace'])
  })

  test('a statement moved to another file with its variables renamed keeps its fingerprint', () => {
    const before = `export async function f(client: any, id: string) {
  const sql = 'SELECT id FROM capture_batch WHERE id=$1'
  await client.query(sql, [id])
}
`
    const after = `export async function moved(db: any, batchId: string) {
  const query = 'SELECT id FROM capture_batch WHERE id=$1'
  await db.query(query, [batchId])
}
`
    const elsewhere = 'src/review/elsewhere.ts'
    assert.strictEqual(
      fingerprintIn(fixture({ files: { [elsewhere]: after } }), elsewhere),
      fingerprintIn(fixture({ files: { [SUMMARY]: before } }), SUMMARY),
    )
  })

  test('a joined entry admits only the foreign constants it names', () => {
    const file = 'src/review/by-batch.repository.ts'
    const joinedRead = `import { sql } from 'drizzle-orm'
import { captureBatches } from '../capture/schema.ts'
export async function f(db: any) {
  return db.execute(sql\`SELECT n.id FROM review_note n JOIN \${captureBatches} b ON b.id=n.batch_id\`)
}
`
    const input = fixture({ files: { [file]: joinedRead } })
    const fingerprint = fingerprintIn(input, file)
    const entry = {
      file,
      fingerprint,
      count: 1,
      tables: { capture_batch: 'capture', review_note: 'review' },
      access: 'read' as const,
    }
    const named = { ...entry, constants: ['captureBatches'] }
    assert.deepEqual(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: [named] } })),
      [],
    )
    assert.deepEqual(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: [entry] } })).sort(),
      ['foreign-constant', 'joined-mismatch'],
    )
  })

  test('a foreign constant import fails with no statement using it', () => {
    const file = `import { captureBatches } from '../capture/schema.ts'
export async function f(db: any) { return db.select().from(captureBatches) }
`
    assert.deepEqual(
      ownership.unlistedEntries(fixture({ files: { [SUMMARY]: file } }))[0]?.constants,
      ['captureBatches'],
    )
    const importOnly = `import { captureBatches } from '../capture/schema.ts'
export const name = captureBatches
`
    assert.ok(kinds(fixture({ files: { [SUMMARY]: importOnly } })).includes('foreign-constant'))
  })

  test('a data command appended to a grant literal is still checked', () => {
    const grants = `export const more = 'GRANT SELECT ON review_note TO intake_reader; DELETE FROM capture_batch'\n`
    assert.deepEqual(
      failures(fixture({ files: { 'src/review/more-grants.ts': grants } })).map((failure) => [
        failure.kind,
        failure.access,
      ]),
      [['unlisted-statement', 'write']],
    )
  })

  test("a read of another owner's view fails", () => {
    const migration = 'CREATE VIEW capture_open AS SELECT id FROM capture_batch;'
    const owners = { ...BASE_MAP.owners, capture: { tables: ['capture_batch', 'capture_open'] } }
    const read = `export async function f(client: any) { await client.query('SELECT id FROM capture_open') }\n`
    assert.deepEqual(
      failures(fixture({ migration, files: { [SUMMARY]: read }, map: { owners } })).map(
        (failure) => [failure.kind, failure.table],
      ),
      [['unlisted-statement', 'capture_open']],
    )
  })

  test("the database registry imports schema.ts only as a namespace, and anyone may import db's repositories", () => {
    const migration = 'CREATE TABLE operator (id uuid PRIMARY KEY);'
    const owners = { ...BASE_MAP.owners, db: { tables: ['operator'] } }
    const schema = `import { pgTable, uuid } from 'drizzle-orm/pg-core'
export const operators = pgTable('operator', { id: uuid('id').primaryKey() })
`
    const shared = `export async function readOperator(client: any) { await client.query('SELECT id FROM operator') }\n`
    const user = `import { readOperator } from '../db/operators.repository.ts'
export const read = readOperator
`
    const files = (database: string) => ({
      'src/db/schema.ts': schema,
      'src/db/operators.repository.ts': shared,
      'src/db/database.ts': database,
      [SUMMARY]: user,
    })
    const namespace = `import * as schema from './schema.ts'
export const tables = schema
`
    assert.deepEqual(kinds(fixture({ migration, files: files(namespace), map: { owners } })), [])
    const named = `import { operators } from './schema.ts'
export const tables = { operators }
`
    assert.ok(
      kinds(fixture({ migration, files: files(named), map: { owners } })).includes(
        'database-schema-import',
      ),
    )
  })

  test("a Drizzle helper keeps its callers' fingerprints when it moves to a repository", () => {
    const helper = `export const inScope = (id: string) => eq(captureBatches.id, id)\n`
    const query = `export async function readOne(db: any, id: string) {
  return db.select().from(captureBatches).where(inScope(id))
}
`
    const header = `import { eq } from 'drizzle-orm'\nimport { captureBatches } from '../capture/schema.ts'\n`
    const before = fixture({ files: { [SUMMARY]: header + helper + query } })
    const after = fixture({
      files: {
        [SUMMARY]: `import { captureBatches } from '../capture/schema.ts'\nimport { inScope } from './scope.repository.ts'\n${query}`,
        'src/review/scope.repository.ts': header + helper,
      },
    })
    const fingerprint = (input: Input) =>
      ownership.unlistedEntries(input).find((entry) => entry.file === SUMMARY)!.fingerprint
    assert.strictEqual(fingerprint(after), fingerprint(before))
  })

  test('a fragment consumer imports only the producers its edges name', () => {
    const producer = `export function liveBatch(alias: string) {
  return \`EXISTS (SELECT 1 FROM capture_batch b WHERE b.id=\${alias}.batch_id)\`
}
export async function readOther(client: any) {
  return client.query('SELECT id FROM capture_batch')
}
`
    const consumer = (imports: string) => `${imports}
export async function f(client: any) {
  await client.query(\`SELECT n.id FROM review_note n WHERE \${live('n')}\`)
}
`
    const files = (imports: string) => ({
      'src/capture/live.repository.ts': producer,
      'src/review/live.repository.ts': consumer(imports),
    })
    const listed = files(`import { liveBatch as live } from '../capture/live.repository.ts'`)
    const fragments = ownership.generateFragments(fixture({ files: listed }))
    assert.deepEqual(kinds(fixture({ files: listed, map: { fragments } })), [])
    const extra = files(
      `import { liveBatch as live, readOther } from '../capture/live.repository.ts'\nexport const other = readOther`,
    )
    assert.deepEqual(kinds(fixture({ files: extra, map: { fragments } })), ['foreign-repository'])
  })

  test("an import of only inline types from another module's repository passes", () => {
    const types = `import { type Batch, lockBatch as _ } from '#/media/batches.repository.ts'\n`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: types } })), ['foreign-repository'])
    const inline = `import { type Batch } from '#/media/batches.repository.ts'\nexport type B = Batch\n`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: inline } })), [])
  })

  test('a literal dynamic import is held to the same import rules', () => {
    const lazy = `export async function f() {
  const { lockBatch } = await import('#/media/batches.repository.ts')
  return lockBatch
}
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: lazy } })), ['foreign-repository'])
    const service = `export async function g() {
  const { addNotes } = await import('./notes.service.ts')
  return addNotes
}
`
    assert.deepEqual(
      kinds(
        fixture({
          files: { 'src/review/notes.service.ts': '', 'src/review/lazy.repository.ts': service },
        }),
      ),
      ['repository-import'],
    )
  })

  test('a repository imports no service, route, transaction or db/authority.ts value', () => {
    const files = {
      'src/db/database.ts': 'export const transaction = 1\nexport type Queryable = unknown\n',
      'src/db/authority.ts': 'export const appendEvent = 1\nexport type Authority = unknown\n',
      'src/review/notes.service.ts': 'export const addNotes = 1\nexport type Note = unknown\n',
      'src/review/routes.ts': 'export const routes = 1\n',
      'src/execution/transaction.ts':
        "export { transaction as executorTransaction } from '#/db/database.ts'\n",
    }
    const repository = (imports: string) => ({
      ...files,
      'src/review/tags.repository.ts': `${imports}\nexport const x = 1\n`,
    })
    for (const allowed of [
      `import type { Queryable } from '../db/database.ts'`,
      `import { type Authority } from '#/db/authority.ts'`,
      `import type { Note } from './notes.service.ts'`,
    ]) {
      assert.deepEqual(kinds(fixture({ files: repository(allowed) })), [], allowed)
    }
    for (const refused of [
      `import { transaction } from '../db/database.ts'`,
      `import { appendEvent } from '#/db/authority.ts'`,
      `import { addNotes } from './notes.service.ts'`,
      `import { routes } from './routes.ts'`,
      `import { executorTransaction } from '../execution/transaction.ts'`,
    ]) {
      assert.deepEqual(
        kinds(fixture({ files: repository(refused) })),
        ['repository-import'],
        refused,
      )
    }
  })

  test('a count that is not a positive integer fails', () => {
    const file = 'src/review/by-batch.repository.ts'
    const joinedRead = `export async function f(client: any) {
  await client.query('SELECT n.id FROM review_note n JOIN capture_batch b ON b.id=n.batch_id')
}
`
    const input = fixture({ files: { [file]: joinedRead } })
    const entry = {
      file,
      fingerprint: fingerprintIn(input, file),
      count: 1,
      tables: { capture_batch: 'capture', review_note: 'review' },
      access: 'read' as const,
    }
    assert.deepEqual(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: [entry] } })),
      [],
    )
    const negative = [entry, { ...entry, file: 'src/review/other.repository.ts', count: -1 }]
    assert.ok(
      kinds(fixture({ files: { [file]: joinedRead }, map: { joined: negative } })).includes(
        'joined-count',
      ),
    )
  })

  test('a repository writes only parameters and the storage shapes the guidelines name', () => {
    const file = 'src/review/notes.repository.ts'
    const drizzle = (written: string) => `import { sql } from 'drizzle-orm'
import { notes } from './schema.ts'
export function f(db: any, p: any, at: Date, state: string) {
  return db.update(notes).set(${written})
}
`
    const raw = (statement: string) =>
      `export function f(client: any, a: string, b: string) { return client.query(\`${statement}\`, [a, b]) }\n`
    const written = (code: string) =>
      kinds(fixture({ files: { [file]: code } })).filter((kind) => kind === 'written-value')
    for (const allowed of [
      drizzle('{ state, at, note: p.note ?? null, cleared: null }'),
      drizzle('{ at: sql`now()`, ran: sql`clock_timestamp()`, seen: sql`${at}::timestamptz` }'),
      drizzle('{ revision: sql`${notes.revision}+1`, attempts: sql`${notes.attempts} - 1` }'),
      drizzle('{ title: sql`coalesce(${p.title}, ${notes.title})` }'),
      drizzle('{ ...p, ...(state ? { at: sql`now()` } : {}) }'),
      raw('UPDATE review_note SET state=$2, cleared=NULL, updated_at=now() WHERE id=$1'),
      raw('UPDATE review_note SET revision=revision+1, title=coalesce($2, title) WHERE id=$1'),
      raw('UPDATE review_note SET attempt_in=reading_in, reading_in=NULL WHERE id=$1'),
      raw(
        'UPDATE review_note SET requested_at=CASE WHEN seq=$2 THEN NULL ELSE requested_at END WHERE id=$1',
      ),
      raw(
        'INSERT INTO review_note(id, state) VALUES($1, $2::text) ON CONFLICT (id) DO UPDATE SET state=excluded.state',
      ),
      raw('INSERT INTO review_note(id) SELECT b.id FROM review_note b WHERE b.id=$1'),
    ]) {
      assert.deepEqual(written(allowed), [], allowed)
    }
    for (const refused of [
      drizzle("{ state: 'done' }"),
      drizzle('{ attempts: 0 }'),
      drizzle('{ closed: true }'),
      drizzle('{ at: new Date() }'),
      drizzle('{ total: p.count + 1 }'),
      drizzle('{ round: sql`${notes.round}+1` }'),
      drizzle("{ state: sql`'done'` }"),
      raw("UPDATE review_note SET state='done' WHERE id=$1"),
      raw('UPDATE review_note SET closed=true WHERE id=$1'),
      raw('UPDATE review_note SET round=round+1 WHERE id=$1'),
      raw('UPDATE review_note SET stale=stale OR $2 WHERE id=$1'),
      raw("INSERT INTO review_note(id, state) VALUES($1, 'open')"),
      raw('INSERT INTO review_note(id, attempts) VALUES($1, 1)'),
    ]) {
      assert.deepEqual(written(refused), ['written-value'], refused)
    }
    const rows = (written: string) => `import { notes } from './schema.ts'
export function f(db: any, rows: any[], p: any) {
  return db.insert(notes).values(${written})
}
`
    for (const allowed of [
      raw('UPDATE review_note SET (state, title) = ($1, $2) WHERE id=$3'),
      raw('INSERT INTO review_note(id, state) VALUES ($1, $2), ($3, $4);'),
      raw('UPDATE review_note SET revision = revision + $2 WHERE id=$1'),
      raw(
        'WITH gone AS (DELETE FROM review_note WHERE id=$1 RETURNING revision) UPDATE review_note SET pruned_through = GREATEST(pruned_through, (SELECT max(revision) FROM gone))',
      ),
      raw(
        'UPDATE review_note SET retry_after = now() + make_interval(secs => least(power($2::integer, attempts+1), $3)) WHERE id=$1',
      ),
      drizzle('{ state: sql`excluded.state` }'),
      drizzle('{ state: sql`CASE WHEN ${notes.seq}=${p.seq} THEN ${p.a} ELSE ${p.b} END` }'),
      rows('rows.map((row) => ({ ...row, id: p.id }))'),
      rows('[{ id: p.id, state: p.state }]'),
    ]) {
      assert.deepEqual(written(allowed), [], allowed)
    }
    for (const refused of [
      raw("INSERT INTO review_note(id, state) VALUES ($1, $2), ($3, 'done')"),
      raw("INSERT INTO review_note(id, state) VALUES ($1, 'done');"),
      raw('UPDATE review_note SET stale = $2::boolean OR stale WHERE id=$1'),
      raw('UPDATE review_note SET approval_round = revision + 1 WHERE id=$1'),
      raw(
        'UPDATE review_note SET retry_after = now() + make_interval(secs => $2 + qty) WHERE id=$1',
      ),
      raw('UPDATE review_note SET revision = GREATEST(revision, (SELECT 100)) WHERE id=$1'),
      raw("UPDATE review_note SET (state, title) = ($1, 'x') WHERE id=$2"),
      raw('UPDATE review_note SET (state, title) = ($1) WHERE id=$2'),
      raw(
        'UPDATE review_note SET pruned_through = GREATEST(pruned_through, (SELECT max(revision) FROM review_note)) WHERE id=$1',
      ),
      raw(
        'UPDATE review_note SET retry_after = now() + make_interval(secs => least($2, $3)) WHERE id=$1',
      ),
      drizzle('{ revision: -1 }'),
      drizzle('{ state: sql`${"done"}::text` }'),
      drizzle('{ title: sql`coalesce(${"none"}, ${notes.title})` }'),
      drizzle('{ round: sql`${notes.revision}+1` }'),
      rows("[{ id: p.id, state: 'done' }]"),
      rows("rows.map((row) => ({ ...row, state: 'done' }))"),
      rows('rows.map((row) => ({ ...row, at: new Date() }))'),
      `import { notes } from './schema.ts'
export function f(db: any, p: any) {
  const row = { id: p.id, state: 'done' }
  return db.insert(notes).values(row)
}
`,
    ]) {
      assert.deepEqual(written(refused), ['written-value'], refused)
    }
    const code = (body: string) => `import { sql } from 'drizzle-orm'
import { notes } from './schema.ts'
export function f(db: any, p: any) {
${body}
}
`
    for (const allowed of [
      raw('UPDATE review_note SET "revision" = "revision" + 1 WHERE id=$1'),
      raw('UPDATE review_note SET revision = CAST($2 AS integer) WHERE id=$1'),
      raw('UPDATE review_note SET title = coalesce(($2), title) WHERE id=$1'),
      drizzle('{ priorRevision: sql`${notes.revision}`, revision: null }'),
      code('  const row = { id: p.id, state: p.state }\n  return db.insert(notes).values(row)'),
      code('  return db.execute(sql`UPDATE review_note SET state=${p.state} WHERE id=${p.id}`)'),
    ]) {
      assert.deepEqual(written(allowed), [], allowed)
    }
    for (const refused of [
      raw("INSERT\n  INTO review_note(id, state) VALUES ($1, 'done')"),
      raw("INSERT  INTO review_note(id, state) VALUES ($1, 'done')"),
      drizzle('{ at: sql`${new Date()}::timestamptz` }'),
      drizzle('{ revision: sql`${p.revision + 1}` }'),
      drizzle('{ priorRevision: sql`${notes.revision}` }'),
      code("  return db.execute(sql`UPDATE review_note SET state=${'done'} WHERE id=${p.id}`)"),
      code("  const state = 'done'\n  return db.update(notes).set({ state })"),
      code("  const row = { state: 'done' }\n  return db.update(notes).set({ state: row.state })"),
      code(
        "  const conflict = { target: notes.id, set: { state: 'done' } }\n  return db.insert(notes).values(p).onConflictDoUpdate(conflict)",
      ),
    ]) {
      assert.deepEqual(written(refused), ['written-value'], refused)
    }
    // Only repositories are held to it: a service holds no SQL at all, by the other rules.
    assert.deepEqual(
      kinds(
        fixture({ files: { 'src/review/notes.ts': `export const state = { state: 'done' }\n` } }),
      ),
      [],
    )
  })

  test('the intake server matches its ownership map', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const found = ownership.analyse(ownership.loadTree(root)).failures
    assert.deepEqual(found.map(ownership.formatFailure), [])
  })
})
