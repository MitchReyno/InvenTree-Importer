import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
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
    migratedModules: [],
    functions: {},
    exempt: [],
    fragments: [],
    joined: [],
    legacy: [],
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
    assert.equal(found.length, 1, `one unlisted statement in ${file}`)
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
    const valueImport = `import { lockBatch } from '../capture/batches.repository.ts'
export const lock = lockBatch
`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: valueImport } })), ['foreign-repository'])
    const typeImport = `import type { lockBatch } from '../capture/batches.repository.ts'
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

  test('a legacy entry admits its statement exactly; a stale or miscounted one fails', () => {
    const file = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch') }\n`
    const input = fixture({ files: { [SUMMARY]: file } })
    const legacy = ownership.generateLegacy(input)
    assert.deepEqual(legacy, [
      {
        file: SUMMARY,
        fingerprint: fingerprintIn(input, SUMMARY),
        count: 1,
        access: 'read',
        reads: ['capture_batch'],
        writes: [],
      },
    ])
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy } })), [])
    assert.deepEqual(kinds(fixture({ map: { legacy } })), ['legacy-count'])
    const twice = [{ ...legacy[0]!, count: 2 }]
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy: twice } })), [
      'legacy-count',
    ])
    const wrong = [{ ...legacy[0]!, access: 'write' as const }]
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy: wrong } })), [
      'legacy-mismatch',
    ])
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
      const legacy = ownership.generateLegacy(
        fixture({ files: { [file]: lock.replace('${name}', 'capture_batch') } }),
      )
      const fingerprint = legacy.length === 1 ? legacy[0]!.fingerprint : ''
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

  test('migratedModules holds a module to its legacy conditions', () => {
    const file = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch') }\n`
    const input = fixture({ files: { [SUMMARY]: file } })
    const legacy = ownership.generateLegacy(input)
    assert.deepEqual(
      kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy, migratedModules: ['capture'] } })),
      ['legacy-migrated-table'],
    )
    // A single-owner carry-over in a migrated module waits for its owner's PR in a repository.
    assert.deepEqual(
      kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy, migratedModules: ['review'] } })),
      ['legacy-migrated-file'],
    )
    const carry = 'src/review/carry.repository.ts'
    const carried = ownership.generateLegacy(fixture({ files: { [carry]: file } }))
    assert.deepEqual(
      kinds(
        fixture({
          files: { [carry]: file },
          map: { legacy: carried, migratedModules: ['review'] },
        }),
      ),
      [],
    )
    assert.deepEqual(kinds(fixture({ map: { migratedModules: ['nowhere'] } })), ['migrated-module'])
  })

  test('a legacy entry stops at its exact statement', () => {
    const one = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch WHERE id=$1 FOR UPDATE', ['x']) }\n`
    const legacy = ownership.generateLegacy(fixture({ files: { [SUMMARY]: one } }))
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: one }, map: { legacy } })), [])
    // A second copy in the same file.
    const two = `${one}export async function g(client: any) { await client.query('SELECT id FROM capture_batch WHERE id=$1 FOR UPDATE', ['y']) }\n`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: two }, map: { legacy } })), [
      'unlisted-statement',
    ])
    // A changed predicate, and a changed lock option.
    for (const changed of [
      one.replace('id=$1', 'id<>$1'),
      one.replace('FOR UPDATE', 'FOR SHARE'),
    ]) {
      assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: changed }, map: { legacy } })).sort(), [
        'legacy-count',
        'unlisted-statement',
      ])
    }
  })

  test('a legacy statement moved to another file with its variables renamed keeps its fingerprint', () => {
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
    const legacy = ownership.generateLegacy(fixture({ files: { [SUMMARY]: before } }))
    const relocated = legacy.map((entry) => ({ ...entry, file: 'src/review/elsewhere.ts' }))
    assert.deepEqual(
      kinds(fixture({ files: { 'src/review/elsewhere.ts': after }, map: { legacy: relocated } })),
      [],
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

  test('a foreign constant import fails once its legacy statement is gone', () => {
    const file = `import { captureBatches } from '../capture/schema.ts'
export async function f(db: any) { return db.select().from(captureBatches) }
`
    const legacy = ownership.generateLegacy(fixture({ files: { [SUMMARY]: file } }))
    assert.deepEqual(legacy[0]?.constants, ['captureBatches'])
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy } })), [])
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
      ownership.generateLegacy(input).find((entry) => entry.file === SUMMARY)!.fingerprint
    assert.equal(fingerprint(after), fingerprint(before))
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
    const types = `import { type Batch, lockBatch as _ } from '../capture/batches.repository.ts'\n`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: types } })), ['foreign-repository'])
    const inline = `import { type Batch } from '../capture/batches.repository.ts'\nexport type B = Batch\n`
    assert.deepEqual(kinds(fixture({ files: { [SUMMARY]: inline } })), [])
  })

  test('a literal dynamic import is held to the same import rules', () => {
    const lazy = `export async function f() {
  const { lockBatch } = await import('../capture/batches.repository.ts')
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
    const file = `export async function f(client: any) { await client.query('SELECT id FROM capture_batch') }\n`
    const legacy = ownership.generateLegacy(fixture({ files: { [SUMMARY]: file } }))
    const negative = [...legacy, { ...legacy[0]!, file: 'src/review/other.ts', count: -1 }]
    assert.ok(
      kinds(fixture({ files: { [SUMMARY]: file }, map: { legacy: negative } })).includes(
        'legacy-count',
      ),
    )
  })

  // The owner PRs in their planned merge order (tasks.md). PR-I takes every remaining module.
  const ownerStages = [
    ['execution', 'operations'],
    ['review', 'operator-review'],
    ['capture'],
    ['media'],
    ['processing'],
    ['processing/match'],
    ['agents'],
  ]
  const moduleOf = (file: string) => {
    const parts = file.replace(/^src\//, '').split('/')
    if (parts.length === 1) return '(root)'
    return parts[0] === 'processing' && parts[1] === 'match' && parts.length > 2
      ? 'processing/match'
      : parts[0]!
  }

  /** Replays the owner PRs and lists each legacy entry that first fails at another PR than its own. */
  const misplacedEntries = (tree: ownership.Input) => {
    const planned = new Set(ownerStages.flat())
    const rest = new Set([...tree.files.keys()].map(moduleOf))
    Object.keys(tree.map.owners).forEach((owner) => rest.add(owner))
    const stages = [...ownerStages, [...rest].filter((module) => !planned.has(module)).sort()]
    const stageOf = (module: string) => stages.findIndex((stage) => stage.includes(module))
    const ownerOf = new Map<string, string>()
    for (const [owner, entry] of Object.entries(tree.map.owners))
      for (const table of entry.tables) ownerOf.set(table, owner)
    const producers = new Set(
      tree.map.fragments?.map((f) => `${f.producer.file}\0${f.producer.name}`),
    )
    const key = (file: string | undefined, fingerprint: string | undefined) =>
      `${file}\0${fingerprint}`
    const producerStatements = new Set(
      ownership
        .analyse(tree)
        .statements.filter((unit) => producers.has(`${unit.file}\0${unit.function}`))
        .map((unit) => key(unit.file, unit.fingerprint)),
    )
    // The standard move's steps 4 and 5. A single-owner statement outside a repository is due
    // at its own module's PR or its owner's; once a carry-over is in a repository, at its owner's.
    const due = (entry: ownership.LegacyEntry) => {
      const home = stageOf(moduleOf(entry.file))
      if (producerStatements.has(key(entry.file, entry.fingerprint))) return home
      if (entry.joined && entry.access === 'write')
        return Math.min(...entry.writes.map((table) => stageOf(ownerOf.get(table)!)))
      if (entry.joined) return home
      const owners = [...entry.reads, ...entry.writes].map((table) => stageOf(ownerOf.get(table)!))
      return entry.file.endsWith('.repository.ts') ? Math.min(...owners) : Math.min(home, ...owners)
    }
    const firstFailure = new Map<string, number>()
    const merged: string[] = []
    stages.forEach((stage, index) => {
      merged.push(...stage)
      const failures = ownership.analyse({
        ...tree,
        map: { ...tree.map, migratedModules: merged },
      }).failures
      for (const failure of failures.filter((f) => f.kind.startsWith('legacy-migrated'))) {
        const entryKey = key(failure.file, /legacy entry (\w+)/.exec(failure.message)?.[1])
        if (!firstFailure.has(entryKey)) firstFailure.set(entryKey, index)
      }
    })
    const wrong: string[] = []
    for (const entry of tree.map.legacy ?? []) {
      const expected = due(entry)
      const found = firstFailure.get(key(entry.file, entry.fingerprint))
      if (found !== expected)
        wrong.push(
          `${entry.file} ${entry.fingerprint}: due at stage ${expected}, first fails at ${found ?? 'none'}`,
        )
    }
    return wrong
  }

  test('each legacy entry first fails at the owner PR the plan assigns it to', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    assert.deepEqual(misplacedEntries(ownership.loadTree(root)), [])
  })

  test("a carry-over read, write or lock in a repository waits for its table owner's PR", () => {
    const statements = {
      read: 'SELECT id FROM capture_batch WHERE id = $1',
      write: 'UPDATE capture_batch SET id = id WHERE id = $1',
      lock: 'SELECT id FROM capture_batch WHERE id = $1 FOR UPDATE',
    }
    for (const [access, sql] of Object.entries(statements)) {
      const code = `export async function f(client: any, id: string) { await client.query('${sql}', [id]) }\n`
      const at = (file: string, migratedModules: string[]) => {
        const legacy = ownership.generateLegacy(fixture({ files: { [file]: code } }))
        assert.equal(legacy[0]?.access, access)
        return fixture({ files: { [file]: code }, map: { legacy, migratedModules } })
      }
      const plain = 'src/review/carry.ts'
      const repository = 'src/review/carry.repository.ts'
      assert.deepEqual(
        kinds(at(plain, ['review'])),
        ['legacy-migrated-file'],
        `${access} left in a plain file`,
      )
      assert.deepEqual(kinds(at(repository, ['review'])), [], `${access} moved into a repository`)
      assert.deepEqual(
        kinds(at(repository, ['review', 'capture'])),
        ['legacy-migrated-file', 'legacy-migrated-table'],
        `${access} still listed at its owner's PR`,
      )
      // The stage replay expects the same: review's PR, then capture's.
      assert.deepEqual(misplacedEntries(at(plain, [])), [])
      assert.deepEqual(misplacedEntries(at(repository, [])), [])
    }
  })

  test("a fragment producer's legacy entries wait for the producer's module", () => {
    // Like match's held.ts producers on processing's tables, or agents/pause.service.ts's inScope.
    const file = 'src/review/scope.ts'
    const code = `export function liveBatch(alias: string) {
  return \`EXISTS (SELECT 1 FROM capture_batch b WHERE b.id=\${alias}.batch_id)\`
}
export async function notes(client: any) {
  await client.query(\`SELECT n.id FROM review_note n WHERE \${liveBatch('n')}\`)
}
`
    const input = fixture({ files: { [file]: code } })
    const fragments = ownership.generateFragments(input)
    assert.deepEqual(
      fragments.map((entry) => entry.producer.name),
      ['liveBatch'],
    )
    const legacy = ownership.generateLegacy(
      fixture({ files: { [file]: code }, map: { fragments } }),
    )
    const at = (migratedModules: string[]) =>
      failures(fixture({ files: { [file]: code }, map: { fragments, legacy, migratedModules } }))
        .filter((failure) => failure.kind.startsWith('legacy-migrated'))
        .map((failure) => failure.kind)
    assert.deepEqual(at([]), [])
    assert.deepEqual(at(['capture']), [], "the producer waits through its table owner's PR")
    assert.ok(at(['capture', 'review']).length > 0, "the producer fails at its own module's PR")
    assert.deepEqual(
      misplacedEntries(fixture({ files: { [file]: code }, map: { fragments, legacy } })),
      [],
    )
  })

  test('the intake server matches its ownership map', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const found = ownership.analyse(ownership.loadTree(root)).failures
    assert.deepEqual(found.map(ownership.formatFailure), [])
  })
})
