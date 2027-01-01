const test = require('node:test')
const assert = require('node:assert/strict')
const {
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  lstat,
  realpath,
  chmod,
  rm,
} = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const {
  HISTORY_SQL,
  KEPT_TABLES,
  batchWipePlan,
  countSql,
  formatReport,
  holdDevelopmentApp,
  parseWipeArgs,
  readAppRecord,
  removeBlobResidue,
  runBatchWipe,
  truncateSql,
} = require('../dev/wipe-batches.cjs')

function table(schema, name) {
  return { schema, name }
}

function foreignKey(schema, name, refSchema, refName) {
  return { schema, table: name, refSchema, refTable: refName }
}

function sampleCatalog() {
  return {
    tables: [
      table('public', 'operator'),
      table('public', 'capture_batch'),
      table('public', 'capture_lot'),
      table('public', 'command'),
      table('public', 'outbox'),
      table('public', 'ui_stream'),
      table('public', 'ui_event'),
      table('public', 'processing_attempt'),
      table('public', 'agent_settings'),
      table('public', 'batch_defaults'),
      table('public', 'deployment_designation'),
      table('public', 'schema_migration'),
      table('public', 'history_identity'),
      table('public', 'idempotency_record'),
      table('public', 'agent_session_raw_output'),
      table('public', 'spare_note'),
      table('dbos', 'workflow_status'),
      table('dbos', 'dbos_migrations'),
      table('dbos', 'workflow_schedules'),
    ],
    foreignKeys: [
      foreignKey('public', 'capture_batch', 'public', 'operator'),
      foreignKey('public', 'capture_batch', 'public', 'ui_stream'),
      foreignKey('public', 'capture_lot', 'public', 'capture_batch'),
      foreignKey('public', 'processing_attempt', 'public', 'capture_batch'),
      foreignKey('public', 'processing_attempt', 'public', 'command'),
      foreignKey('public', 'outbox', 'public', 'command'),
      foreignKey('public', 'ui_event', 'public', 'ui_stream'),
      foreignKey('public', 'agent_settings', 'public', 'operator'),
      foreignKey('public', 'batch_defaults', 'public', 'operator'),
    ],
  }
}

test('the plan empties batches and the rows linked to them', () => {
  const plan = batchWipePlan(sampleCatalog())
  assert.equal(plan.conflicts.length, 0)
  for (const name of [
    'public.capture_batch',
    'public.capture_lot',
    'public.command',
    'public.outbox',
    'public.ui_stream',
    'public.ui_event',
    'public.processing_attempt',
    'public.idempotency_record',
    'public.agent_session_raw_output',
    'dbos.workflow_status',
  ]) {
    assert.ok(plan.wipe.includes(name), name)
  }
  for (const name of [
    'public.operator',
    'public.agent_settings',
    'public.batch_defaults',
    'public.deployment_designation',
    'public.schema_migration',
    'public.history_identity',
    'dbos.dbos_migrations',
    'dbos.workflow_schedules',
  ]) {
    assert.ok(plan.keep.includes(name), name)
    assert.equal(plan.wipe.includes(name), false, name)
  }
  assert.deepEqual(plan.left, ['public.spare_note'])
})

test('the actor lane is wiped while its row can name an attempt, and left alone once it cannot', () => {
  // Migration 0088 drops the lane's attempt, and may refuse until this wipe has run before it.
  const before = sampleCatalog()
  before.tables.push(table('public', 'processing_lane'))
  before.foreignKeys.push(foreignKey('public', 'processing_lane', 'public', 'operator'))
  const after = structuredClone(before)
  before.foreignKeys.push(foreignKey('public', 'processing_lane', 'public', 'processing_attempt'))

  const earlier = batchWipePlan(before)
  assert.deepEqual(earlier.conflicts, [])
  assert.ok(earlier.wipe.includes('public.processing_lane'))

  const current = batchWipePlan(after)
  assert.deepEqual(current.conflicts, [])
  assert.ok(current.left.includes('public.processing_lane'))
})

test('configuration that points at a batch blocks the wipe', () => {
  const catalog = sampleCatalog()
  catalog.foreignKeys.push(foreignKey('public', 'agent_settings', 'public', 'capture_batch'))
  const plan = batchWipePlan(catalog)
  assert.ok(plan.conflicts.some((line) => line.includes('public.agent_settings')))
  assert.equal(plan.wipe.includes('public.agent_settings'), false)
})

test('kept configuration is an explicit list and excludes the batch table', () => {
  assert.ok(KEPT_TABLES.includes('public.agent_settings'))
  assert.ok(KEPT_TABLES.includes('public.batch_defaults'))
  assert.ok(KEPT_TABLES.includes('public.deployment_designation'))
  assert.ok(KEPT_TABLES.includes('public.media_store_identity'))
  assert.equal(KEPT_TABLES.includes('public.capture_batch'), false)
})

test('truncate names only the wiped tables and does not cascade', () => {
  const sql = truncateSql(['public.capture_batch', 'public.capture_lot'])
  assert.equal(sql, 'TRUNCATE "public"."capture_batch", "public"."capture_lot"')
  assert.equal(sql.includes('CASCADE'), false)
  assert.throws(() => truncateSql(['public.capture_batch;drop']), /unexpected_database_name/)
})

test('a count query reads each wiped table', () => {
  const sql = countSql(['public.capture_batch'])
  assert.match(sql, /FROM "public"\."capture_batch"/)
  assert.match(sql, /'public\.capture_batch'/)
})

test('the report names the database, the batches and the settings that stay', () => {
  const plan = batchWipePlan(sampleCatalog())
  const counts = new Map([
    ['public.capture_batch', 2],
    ['public.capture_lot', 4],
  ])
  const text = formatReport({
    databaseName: 'intake_dev_' + 'a'.repeat(32),
    targetKind: 'local-inventree',
    plan,
    counts,
    blobFiles: 3,
    appRunning: true,
  })
  assert.match(text, /intake_dev_a{32} \(local-inventree\)/)
  assert.match(text, /Would remove 2 batches/)
  assert.match(text, /capture_batch  2/)
  assert.match(text, /Keeping:\n {2}operator/)
  assert.match(text, /Would remove 3 stored media files/)
  assert.match(text, /pnpm dev is running/)
  assert.equal(text.includes('password'), false)
})

test('arguments are only write and help', () => {
  assert.deepEqual(parseWipeArgs([]), { write: false, help: false })
  assert.deepEqual(parseWipeArgs(['--write']), { write: true, help: false })
  assert.throws(() => parseWipeArgs(['--database']), /unknown_wipe_argument/)
})

test('--yes, which applied migrations still print, is refused and names --write', () => {
  for (const argv of [['--yes'], ['--write', '--yes'], ['--yes', '--write']]) {
    assert.throws(() => parseWipeArgs(argv), /yes_was_removed_use_write_alone/)
  }
})

test('a dry run prints the plan and writes nothing', async () => {
  let transacted = false
  const lines = []
  const result = await runBatchWipe({
    databaseName: 'intake_dev_example',
    catalog: sampleCatalog(),
    counts: new Map([['public.capture_batch', 1]]),
    blobFiles: 0,
    write: false,
    appRunning: false,
    log: (line) => lines.push(line),
    transact: async () => {
      transacted = true
    },
    removeBlobs: async () => 0,
  })
  assert.equal(result.wrote, false)
  assert.equal(transacted, false)
  const output = lines.join('')
  assert.match(output, /Would remove 1 batch/)
  assert.match(
    output,
    /\nNothing was changed\. To remove these batches, run: pnpm dev:wipe-batches --write\n$/,
  )
})

function openWrite(catalog) {
  return {
    holdApp: async () => async () => {},
    readCatalog: async () => catalog,
  }
}

test('writing requires a stopped app, and does not take the lock to refuse', async () => {
  const catalog = sampleCatalog()
  let held = false
  const base = {
    databaseName: 'intake_dev_example',
    catalog,
    counts: new Map([['public.capture_batch', 1]]),
    blobFiles: 0,
    write: true,
    log: () => {},
    ...openWrite(catalog),
    holdApp: async () => {
      held = true
      return async () => {}
    },
    transact: async () => {
      throw new Error('transact should not run')
    },
    removeBlobs: async () => {
      throw new Error('blobs should not be removed')
    },
  }
  await assert.rejects(runBatchWipe({ ...base, appRunning: true }), /development_app_running/)
  assert.equal(held, false)
  await assert.rejects(
    runBatchWipe({
      ...base,
      appRunning: false,
      holdApp: async () => {
        throw new Error('development_app_running')
      },
    }),
    /development_app_running/,
  )
})

test('a running app that can pause is paused for a write, after the plan is printed', async () => {
  const steps = []
  const lines = []
  const catalog = sampleCatalog()
  const options = {
    databaseName: 'intake_dev_example',
    catalog,
    counts: new Map([['public.capture_batch', 1]]),
    blobFiles: 0,
    appRunning: true,
    appPauses: true,
    log: (line) => lines.push(line),
    holdApp: async () => {
      steps.push(lines.some((line) => /Would remove 1 batch/.test(line)) ? 'pause' : 'too early')
      return async () => steps.push('resume')
    },
    readCatalog: async () => catalog,
    transact: async (work) => {
      steps.push('wipe')
      await work(async () => ({ rowCount: 1 }))
    },
    removeBlobs: async () => 0,
  }
  await runBatchWipe({ ...options, write: false })
  assert.deepEqual(steps, [])
  assert.match(lines.join(''), /With --write it pauses, then starts again/)
  await runBatchWipe({ ...options, write: true })
  assert.deepEqual(steps, ['pause', 'wipe', 'resume'])
})

test('a write truncates linked tables, rotates history, then removes media files', async () => {
  const statements = []
  let blobsRemoved = false
  const lines = []
  const result = await runBatchWipe({
    databaseName: 'intake_dev_example',
    blobRoot: join('state', 'retained', 'blobs'),
    catalog: sampleCatalog(),
    counts: new Map([['public.capture_batch', 2]]),
    blobFiles: 1,
    write: true,
    appRunning: false,
    ...openWrite(sampleCatalog()),
    log: (line) => lines.push(line),
    transact: async (work) => {
      await work(async (sql) => {
        statements.push(sql)
        return { rowCount: 1 }
      })
    },
    removeBlobs: async () => {
      blobsRemoved = true
      return 1
    },
  })
  assert.equal(result.wrote, true)
  assert.equal(statements.length, 2)
  assert.match(statements[0], /TRUNCATE/)
  assert.match(statements[0], /"public"\."capture_batch"/)
  assert.match(statements[0], /"public"\."command"/)
  assert.equal(statements[0].includes('"public"."operator"'), false)
  assert.equal(statements[0].includes('CASCADE'), false)
  assert.equal(statements[1], HISTORY_SQL)
  assert.equal(blobsRemoved, true)
  assert.match(lines.join(''), /Removed the batches/)
  assert.doesNotMatch(lines.join(''), /Nothing was changed/)
})

test('a failed history update removes no media files and releases the lock', async () => {
  let blobsRemoved = false
  let released = false
  await assert.rejects(
    runBatchWipe({
      databaseName: 'intake_dev_example',
      blobRoot: join('state', 'retained', 'blobs'),
      catalog: sampleCatalog(),
      counts: new Map(),
      blobFiles: 1,
      write: true,
      appRunning: false,
      log: () => {},
      ...openWrite(sampleCatalog()),
      holdApp: async () => async () => {
        released = true
      },
      transact: async (work) => {
        await work(async () => ({ rowCount: 0 }))
      },
      removeBlobs: async () => {
        blobsRemoved = true
        return 0
      },
    }),
    /history_identity_missing/,
  )
  assert.equal(blobsRemoved, false)
  assert.equal(released, true)
})

test('a write holds the supervisor lock until the media files are gone', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'wipe-lock-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const catalog = sampleCatalog()
  const held = { transact: false, blobs: false }
  await runBatchWipe({
    databaseName: 'intake_dev_example',
    blobRoot: join('state', 'retained', 'blobs'),
    catalog,
    counts: new Map([['public.capture_batch', 1]]),
    blobFiles: 1,
    write: true,
    appRunning: false,
    log: () => {},
    holdApp: () => holdDevelopmentApp(root),
    readCatalog: async () => catalog,
    transact: async (work) => {
      held.transact = true
      await assert.rejects(holdDevelopmentApp(root), /development_app_running/)
      await work(async () => ({ rowCount: 1 }))
    },
    removeBlobs: async () => {
      held.blobs = true
      await assert.rejects(holdDevelopmentApp(root), /development_app_running/)
      return 1
    },
  })
  assert.equal(held.transact, true)
  assert.equal(held.blobs, true)
  const release = await holdDevelopmentApp(root)
  await release()
})

test('a write refuses when the tables changed after the plan was printed', async () => {
  const catalog = sampleCatalog()
  const changed = sampleCatalog()
  changed.tables.push(table('public', 'capture_note'))
  changed.foreignKeys.push(foreignKey('public', 'capture_note', 'public', 'capture_batch'))
  let released = false
  let transacted = false
  const lines = []
  await assert.rejects(
    runBatchWipe({
      databaseName: 'intake_dev_example',
      catalog,
      counts: new Map([['public.capture_batch', 1]]),
      blobFiles: 0,
      write: true,
      appRunning: false,
      log: (line) => lines.push(line),
      holdApp: async () => async () => {
        released = true
      },
      readCatalog: async () => changed,
      transact: async () => {
        transacted = true
      },
      removeBlobs: async () => 0,
    }),
    /batch_wipe_plan_changed/,
  )
  assert.equal(transacted, false)
  assert.equal(released, true)
  assert.match(lines.join(''), /tables changed/)
})

test('a write refuses when configuration starts pointing at a batch', async () => {
  const catalog = sampleCatalog()
  const changed = sampleCatalog()
  changed.foreignKeys.push(foreignKey('public', 'agent_settings', 'public', 'capture_batch'))
  let released = false
  let transacted = false
  await assert.rejects(
    runBatchWipe({
      databaseName: 'intake_dev_example',
      catalog,
      counts: new Map([['public.capture_batch', 1]]),
      blobFiles: 0,
      write: true,
      appRunning: false,
      log: () => {},
      holdApp: async () => async () => {
        released = true
      },
      readCatalog: async () => changed,
      transact: async () => {
        transacted = true
      },
      removeBlobs: async () => 0,
    }),
    /batch_wipe_would_remove_configuration/,
  )
  assert.equal(transacted, false)
  assert.equal(released, true)
})

async function tempBlobRoot() {
  // macOS tmpdir is reached through /var, a symlink. The root check requires the path itself.
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'wipe-batches-'))
  return join(directory, 'retained', 'blobs')
}

test('media files go and the store marker stays', async () => {
  const root = await tempBlobRoot()
  await mkdir(join(root, 'objects', 'ab'), { recursive: true })
  await mkdir(join(root, 'staging'), { recursive: true })
  await writeFile(join(root, '.media-store.json'), '{}\n')
  await writeFile(join(root, 'objects', 'ab', 'digest'), 'bytes')
  await writeFile(join(root, 'staging', 'upload'), 'partial')
  const removed = await removeBlobResidue(root)
  assert.equal(removed, 2)
  assert.equal((await lstat(join(root, '.media-store.json'))).isFile(), true)
  await assert.rejects(lstat(join(root, 'objects', 'ab', 'digest')), { code: 'ENOENT' })
  await assert.rejects(lstat(join(root, 'staging', 'upload')), { code: 'ENOENT' })
})

test('a symlink in the media store is left untouched', async () => {
  const root = await tempBlobRoot()
  await mkdir(join(root, 'objects'), { recursive: true })
  await writeFile(join(root, 'objects', 'kept'), 'bytes')
  await symlink(join(root, 'objects', 'kept'), join(root, 'objects', 'link'))
  await assert.rejects(removeBlobResidue(root), /blob_symlink_refused/)
  assert.equal((await lstat(join(root, 'objects', 'kept'))).isFile(), true)
  assert.equal((await lstat(join(root, 'objects', 'link'))).isSymbolicLink(), true)
})

test('the app record accepts only this app database and its media root', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'wipe-batches-app-'))
  const databaseName = `intake_dev_${'a'.repeat(32)}`
  const record = {
    version: 3,
    databaseName,
    blobRoot: join(root, 'retained', 'blobs'),
    target: { kind: 'local-inventree' },
    apiUrl: 'postgresql://intake:secret@127.0.0.1/db',
  }
  await writeFile(join(root, 'app.json'), JSON.stringify(record), { mode: 0o600 })
  const read = await readAppRecord(root)
  assert.equal(read.databaseName, databaseName)
  assert.equal(read.targetKind, 'local-inventree')
  assert.equal(JSON.stringify(read).includes('secret'), false)

  await chmod(join(root, 'app.json'), 0o644)
  await assert.rejects(readAppRecord(root), /private_dev_state_required/)
  await chmod(join(root, 'app.json'), 0o600)
  await writeFile(
    join(root, 'app.json'),
    JSON.stringify({ ...record, blobRoot: join(root, 'elsewhere') }),
    { mode: 0o600 },
  )
  await assert.rejects(readAppRecord(root), /blob_root_refused/)
})

test('a database that is not an intake database is refused', () => {
  assert.throws(
    () =>
      batchWipePlan({
        tables: [table('public', 'operator')],
        foreignKeys: [],
      }),
    /capture_batch_missing/,
  )
})
