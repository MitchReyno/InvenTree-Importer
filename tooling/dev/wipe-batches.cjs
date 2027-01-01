#!/usr/bin/env node
// Clears batches from the development database `pnpm dev` is using.
// Settings, agent configuration, batch defaults and the inventory designation stay.
// The app's witness files are set aside, or the wipe refuses when they guard another InvenTree.
// A run with no flags only prints the plan. Removal needs --write.
// The write pauses a running `pnpm dev`, holds the development supervisor lock, and stops if the tables changed after the plan.

const { lstat, readdir, readFile, realpath, rmdir, unlink } = require('node:fs/promises')
const { createRequire } = require('node:module')
const { join, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')
const { isDeepStrictEqual } = require('node:util')
const { savedServerEnvironment } = require('./saved-servers.cjs')
const { settingsRefusalLines, DevelopmentSettingsError } = require('./settings.cjs')
const { appStateRoot } = require('./app-state.cjs')
const { refusalLines } = require('./live-app.cjs')
const { pauseApps, pauseSocket } = require('./pause.cjs')
const { claimSupervisorLock, supervisorRunning } = require('./supervisor-lock.cjs')
const { inspectWitnesses, setAsideRoot, setWitnessesAside } = require('./witness-files.cjs')

const repository = resolve(__dirname, '../..')
const intake = join(repository, 'intake-server')
const requirePg = createRequire(join(intake, 'package.json'))

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/

// Configuration and identity. A table named here is never emptied.
// Add a new configuration table here when it should survive a batch wipe.
const KEPT_TABLES = [
  'public.operator',
  'public.target',
  'public.target_context',
  'public.operator_identity',
  'public.access_login',
  'public.access_session',
  'public.agent_settings',
  'public.agent_provider_settings',
  'public.agent_settings_save_receipt',
  'public.agent_credential_owner',
  'public.agent_credential_hold',
  'public.agent_credential_in_use',
  'public.agent_credential_observed_default',
  'public.agent_model_catalog',
  'public.agent_vm_model_catalog',
  'public.agent_token_check',
  'public.batch_defaults',
  'public.deployment_designation',
  'public.executor_deployment',
  'public.executor_origin_target',
  'public.executor_target_claim',
  'public.processing_profile',
  'public.processing_stage_guide',
  'public.processing_stage_instructions',
  'public.media_store_identity',
  'public.schema_migration',
  'public.history_identity',
  'dbos.application_versions',
  'dbos.dbos_migrations',
  'dbos.queues',
  'dbos.workflow_schedules',
]

// Batch residue with no foreign key, so the link walk would leave it behind.
const RESIDUE_TABLES = [
  'public.idempotency_record',
  'public.agent_session_raw_output',
  'public.processing_figure_blob_release',
]

const HISTORY_SQL = 'UPDATE public.history_identity SET id = gen_random_uuid() WHERE singleton'

/** The last thing a run without --write prints. */
const NOTHING_CHANGED =
  '\nNothing was changed. To remove these batches, run: pnpm dev:wipe-batches --write\n'

const WITNESSES_LEFT = `
The batches are gone, but the records of this app's InvenTree writes could not all be set aside.
Until they are, the app can't write to InvenTree. Run pnpm dev:wipe-batches --write again.
`

const CANNOT_PAUSE =
  'cannot pause, because it is a live app, still starting or from an older version. Stop it before passing --write.'

const USAGE = `pnpm dev:wipe-batches
    Print the batches and linked rows the current development database would lose.
pnpm dev:wipe-batches --write
    Remove them. A running pnpm dev pauses meanwhile. Settings and the InvenTree server stay.
    Refused once the app has written to an InvenTree other than the local one.
`

function tableId(schema, name) {
  if (!IDENTIFIER.test(schema) || !IDENTIFIER.test(name)) {
    throw new Error('unexpected_database_name')
  }
  return `${schema}.${name}`
}

function qualified(id) {
  const dot = id.indexOf('.')
  const schema = id.slice(0, dot)
  const name = id.slice(dot + 1)
  if (!IDENTIFIER.test(schema) || !IDENTIFIER.test(name)) {
    throw new Error('unexpected_database_name')
  }
  return `"${schema}"."${name}"`
}

function addLink(map, key, value) {
  const linked = map.get(key)
  if (linked) {
    linked.add(value)
    return
  }
  map.set(key, new Set([value]))
}

/**
 * Tables a batch wipe empties, and the configuration it leaves.
 * `conflicts` names a kept table that points at a wiped one: emptying either would drop configuration.
 */
function batchWipePlan(catalog) {
  const kept = new Set(KEPT_TABLES)
  const present = new Set(catalog.tables.map((table) => tableId(table.schema, table.name)))
  if (!present.has('public.capture_batch')) {
    throw new Error('capture_batch_missing')
  }
  if (!present.has('public.schema_migration') || !present.has('public.history_identity')) {
    throw new Error('intake_database_required')
  }

  const incoming = new Map()
  const outgoing = new Map()
  for (const key of catalog.foreignKeys) {
    const from = tableId(key.schema, key.table)
    const to = tableId(key.refSchema, key.refTable)
    if (!present.has(from) || !present.has(to)) {
      throw new Error('unexpected_database_name')
    }
    addLink(incoming, to, from)
    addLink(outgoing, from, to)
  }

  const wipe = new Set(['public.capture_batch'])
  for (const name of RESIDUE_TABLES) {
    if (present.has(name)) {
      wipe.add(name)
    }
  }
  for (const name of present) {
    if (name.startsWith('dbos.') && !kept.has(name)) {
      wipe.add(name)
    }
  }

  let grew = true
  while (grew) {
    grew = false
    for (const table of [...wipe]) {
      const related = [...(incoming.get(table) ?? []), ...(outgoing.get(table) ?? [])]
      for (const other of related) {
        if (kept.has(other) || wipe.has(other)) {
          continue
        }
        wipe.add(other)
        grew = true
      }
    }
  }

  const conflicts = []
  for (const table of kept) {
    if (!present.has(table)) {
      continue
    }
    if (wipe.has(table)) {
      conflicts.push(table)
    }
    for (const parent of outgoing.get(table) ?? []) {
      if (wipe.has(parent)) {
        conflicts.push(`${table} references ${parent}`)
      }
    }
  }

  const keep = KEPT_TABLES.filter((name) => present.has(name))
  const left = [...present].filter((name) => !wipe.has(name) && !kept.has(name)).sort()
  return { wipe: [...wipe].sort(), keep, left, conflicts }
}

function sameList(left, right) {
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}

function samePlan(left, right) {
  return (
    sameList(left.wipe, right.wipe) &&
    sameList(left.keep, right.keep) &&
    sameList(left.left, right.left) &&
    sameList(left.conflicts, right.conflicts)
  )
}

function truncateSql(ids) {
  if (ids.length === 0) {
    throw new Error('capture_batch_missing')
  }
  return `TRUNCATE ${ids.map(qualified).join(', ')}`
}

function countSql(ids) {
  return ids
    .map((id) => `SELECT '${id}' AS id, count(*)::int AS n FROM ${qualified(id)}`)
    .join(' UNION ALL ')
}

function writeRecords(count) {
  return count === 1 ? '1 record' : `${count} records`
}

const NO_WITNESSES = { count: 0, movable: true }

/** What a wipe does with the app's witness files, for the plan it prints. */
function witnessPlanLines({ root, witnesses }) {
  if (witnesses.count === 0) {
    return []
  }
  if (!witnesses.movable) {
    return ['', 'With --write this refuses:', ...witnessRefusalLines({ root, witnesses })]
  }
  return [
    '',
    `Would set aside ${writeRecords(witnesses.count)} of InvenTree writes, which would otherwise stop this app writing again.`,
    `They are moved, never deleted, to ${setAsideRoot(root)}`,
  ]
}

function witnessRefusalLines({ root, witnesses }) {
  return [
    `This app has ${writeRecords(witnesses.count)} of writes to an InvenTree that is not known to be the local development one.`,
    'They stop stock being added twice, and only the batches can show what they stand for. Without the batches the app could never write again.',
    `To keep the app, leave its batches. To start again, stop it, move ${root} somewhere safe and set the app up again.`,
    'The new app will not know what this one added, so check InvenTree before approving the same lots.',
  ]
}

/** Refuses while witness files guard an InvenTree that outlives this app's data. */
function requireWitnessesMovable({ root, witnesses }) {
  if (!witnesses.movable) {
    throw Object.assign(new Error('wipe_would_block_inventree_writes'), {
      details: witnessRefusalLines({ root, witnesses }),
    })
  }
}

function bare(id) {
  return id.startsWith('public.') ? id.slice('public.'.length) : id
}

function formatReport({
  databaseName,
  targetKind,
  plan,
  counts,
  blobFiles,
  appRunning,
  appPauses = false,
  root,
  witnesses = NO_WITNESSES,
}) {
  const batches = counts.get('public.capture_batch') ?? 0
  const where = targetKind ? `${databaseName} (${targetKind})` : databaseName
  const lines = [
    `Database ${where}.`,
    `Would remove ${batches} ${batches === 1 ? 'batch' : 'batches'} and the rows linked to them.`,
    'Settings, saved agents, batch defaults and the inventory designation stay.',
    'Stock already written to the InvenTree server stays there. The local record of those writes is removed with the batches.',
    '',
    'Would remove:',
  ]
  const nonempty = plan.wipe.filter((id) => (counts.get(id) ?? 0) > 0)
  if (nonempty.length === 0) {
    lines.push('  no rows')
  }
  for (const id of nonempty) {
    lines.push(`  ${bare(id)}  ${counts.get(id)}`)
  }
  const empty = plan.wipe.length - nonempty.length
  if (empty > 0) {
    lines.push(`  ${empty} empty linked tables`)
  }
  lines.push('', 'Keeping:')
  for (const id of plan.keep) {
    lines.push(`  ${bare(id)}`)
  }
  if (plan.left.length > 0) {
    lines.push('', 'Leaving unlinked tables:')
    for (const id of plan.left) {
      lines.push(`  ${bare(id)}`)
    }
  }
  if (blobFiles > 0) {
    lines.push('', `Would remove ${blobFiles} stored media files.`)
  }
  lines.push(...witnessPlanLines({ root, witnesses }))
  if (appRunning) {
    lines.push(
      '',
      appPauses
        ? 'pnpm dev is running. With --write it pauses, then starts again.'
        : `pnpm dev is running and ${CANNOT_PAUSE}`,
    )
  }
  return `${lines.join('\n')}\n`
}

function parseWipeArgs(argv) {
  let write = false
  let help = false
  for (const arg of argv) {
    if (arg === '--write') {
      write = true
    } else if (arg === '--yes') {
      // Applied migrations still print the command with --yes, so say what to run instead.
      throw new Error('yes_was_removed_use_write_alone')
    } else if (arg === '--help') {
      help = true
    } else {
      throw new Error('unknown_wipe_argument')
    }
  }
  return { write, help }
}

function assertBlobRoot(blobRoot) {
  if (!blobRoot.endsWith(`${sep}retained${sep}blobs`)) {
    throw new Error('blob_root_refused')
  }
}

/** Follows no link at any level, so media removal reaches nothing outside the store. */
async function collectBlobFiles(directory, files, directories) {
  let entries
  try {
    if ((await lstat(directory)).isSymbolicLink()) {
      throw new Error('blob_symlink_refused')
    }
    entries = await readdir(directory)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  for (const name of entries) {
    const path = join(directory, name)
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      throw new Error('blob_symlink_refused')
    }
    if (stat.isDirectory()) {
      await collectBlobFiles(path, files, directories)
      directories.push(path)
      continue
    }
    if (!stat.isFile()) {
      throw new Error('blob_symlink_refused')
    }
    files.push(path)
  }
}

async function blobFiles(blobRoot) {
  assertBlobRoot(blobRoot)
  let stat
  try {
    stat = await lstat(blobRoot)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { files: [], directories: [] }
    }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isDirectory() || (await realpath(blobRoot)) !== blobRoot) {
    throw new Error('blob_root_refused')
  }
  const files = []
  const directories = []
  await collectBlobFiles(join(blobRoot, 'objects'), files, directories)
  await collectBlobFiles(join(blobRoot, 'staging'), files, directories)
  return { files, directories }
}

async function countBlobFiles(blobRoot) {
  const found = await blobFiles(blobRoot)
  return found.files.length
}

async function removeBlobResidue(blobRoot) {
  const found = await blobFiles(blobRoot)
  for (const file of found.files) {
    await unlink(file)
  }
  for (const directory of found.directories.reverse()) {
    await rmdir(directory)
  }
  return found.files.length
}

async function runBatchWipe({
  databaseName,
  targetKind,
  blobRoot,
  catalog,
  counts,
  blobFiles: storedFiles,
  write,
  appRunning,
  appPauses = false,
  root,
  readWitnesses,
  setAside,
  holdApp,
  readCatalog,
  log,
  transact,
  removeBlobs,
}) {
  const plan = batchWipePlan(catalog)
  if (plan.conflicts.length > 0) {
    log(
      `Refusing: configuration points at a table the wipe would empty.\n${plan.conflicts.join('\n')}\n`,
    )
    throw new Error('batch_wipe_would_remove_configuration')
  }
  const witnesses = await readWitnesses()
  log(
    formatReport({
      databaseName,
      targetKind,
      plan,
      counts,
      blobFiles: storedFiles,
      appRunning,
      appPauses,
      root,
      witnesses,
    }),
  )
  if (!write) {
    log(witnesses.movable ? NOTHING_CHANGED : '\nNothing was changed.\n')
    return { wrote: false, plan }
  }
  requireWitnessesMovable({ root, witnesses })
  if (appRunning && !appPauses) {
    throw new Error('development_app_running')
  }
  // The plan above was read before this lock. Hold it so pnpm dev cannot start, then read the tables again.
  const release = await holdApp()
  let failed = false
  try {
    const fresh = batchWipePlan(await readCatalog())
    if (fresh.conflicts.length > 0) {
      log(
        `Refusing: configuration points at a table the wipe would empty.\n${fresh.conflicts.join('\n')}\n`,
      )
      throw new Error('batch_wipe_would_remove_configuration')
    }
    if (!samePlan(plan, fresh)) {
      log(
        'The tables changed after the plan was printed. Run the command again to see the new plan.\n',
      )
      throw new Error('batch_wipe_plan_changed')
    }
    // The app may have written since the plan, so read them again now that it is stopped.
    requireWitnessesMovable({ root, witnesses: await readWitnesses() })
    await transact(async (query) => {
      await query(truncateSql(fresh.wipe))
      const updated = await query(HISTORY_SQL)
      if (updated.rowCount !== 1) {
        throw new Error('history_identity_missing')
      }
    })
    log('Removed the batches and their linked rows.\n')
    // Only after the commit: until then the files still guard these rows. A stop from here on
    // leaves files that block every write, never a missing one, and the next run moves the rest.
    const aside = await setAside().catch((error) => {
      log(WITNESSES_LEFT)
      throw error
    })
    if (aside.count > 0) {
      log(`Set aside ${writeRecords(aside.count)} of InvenTree writes in ${aside.folder}\n`)
    }
    const removedFiles = blobRoot ? await removeBlobs(blobRoot) : 0
    log(`Removed ${removedFiles} stored media files.\n`)
    return { wrote: true, plan: fresh }
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (failed) {
      await release().catch(() => {})
    } else {
      await release()
    }
  }
}

function rowsToCatalog(tableRows, keyRows) {
  return {
    tables: tableRows.map((row) => ({ schema: row.schema, name: row.name })),
    foreignKeys: keyRows.map((row) => ({
      schema: row.schema,
      table: row.table,
      refSchema: row.ref_schema,
      refTable: row.ref_table,
    })),
  }
}

const CATALOG_TABLES = `
  SELECT n.nspname AS schema, c.relname AS name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND n.nspname IN ('public', 'dbos')
`

const CATALOG_KEYS = `
  SELECT ns.nspname AS schema, cl.relname AS table,
         cns.nspname AS ref_schema, cf.relname AS ref_table
  FROM pg_constraint con
  JOIN pg_class cl ON cl.oid = con.conrelid
  JOIN pg_namespace ns ON ns.oid = cl.relnamespace
  JOIN pg_class cf ON cf.oid = con.confrelid
  JOIN pg_namespace cns ON cns.oid = cf.relnamespace
  WHERE con.contype = 'f'
    AND ns.nspname IN ('public', 'dbos')
    AND cns.nspname IN ('public', 'dbos')
`

async function loadCatalog(client) {
  const [tableRows, keyRows] = await Promise.all([
    client.query(CATALOG_TABLES),
    client.query(CATALOG_KEYS),
  ])
  return rowsToCatalog(tableRows.rows, keyRows.rows)
}

async function countRows(client, ids) {
  const result = await client.query(countSql(ids))
  return new Map(result.rows.map((row) => [row.id, row.n]))
}

async function transact(client, work) {
  await client.query('BEGIN')
  try {
    const outcome = await work((sql) => client.query(sql))
    await client.query('COMMIT')
    return outcome
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

/** Pauses the app running at `root`, if one is, and returns what starts it again. */
async function pauseRunningApp(root) {
  const roots = (await supervisorRunning(root)) ? [root] : []
  return pauseApps(roots, { log: (text) => process.stdout.write(text) })
}

/** Holds the lock with the app paused. Releasing it starts the app again. */
async function pauseAndHold(root) {
  const resume = await pauseRunningApp(root)
  try {
    const release = await holdDevelopmentApp(root)
    return async () => {
      try {
        await release()
      } finally {
        await resume()
      }
    }
  } catch (error) {
    await resume()
    throw error
  }
}

/** The same exclusive lock `pnpm dev` takes, held until the caller releases it. */
async function holdDevelopmentApp(root) {
  try {
    return await claimSupervisorLock(root)
  } catch (error) {
    if (error && error.message === 'development_supervisor_lock_exists_inspect_owned_state') {
      throw new Error('development_app_running')
    }
    throw error
  }
}

const APP_RECORD_MAX_BYTES = 32768

/**
 * Where this app writes, when that is an InvenTree kept only for development: the local one, or
 * the built-in mock, which names no target. Each must be recorded just as setup writes it, as
 * intake-server/src/dev/state.ts requires, so a damaged record counts as another InvenTree.
 */
async function developmentOrigin({ version, target, runnerConfig }) {
  if (version === 3) {
    const { LOCAL_INVENTREE } = await import(pathToFileURL(join(intake, 'src/dev/target.ts')).href)
    return isDeepStrictEqual(target, { ...LOCAL_INVENTREE }) ? LOCAL_INVENTREE.origin : undefined
  }
  const profile = runnerConfig?.profile
  const isMock =
    version === 1 &&
    target === undefined &&
    profile?.kind === 'owned-disposable' &&
    isLoopbackOrigin(profile.origin)
  return isMock ? profile.origin : undefined
}

function isLoopbackOrigin(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    return false
  }
  const url = new URL(value)
  return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === value
}

/** The database and media root recorded for this development app. */
async function readAppRecord(root) {
  if ((await realpath(root)) !== root) {
    throw new Error('private_dev_state_required')
  }
  const path = join(root, 'app.json')
  const stat = await lstat(path)
  if (
    stat.size > APP_RECORD_MAX_BYTES ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid()) ||
    stat.mode & 0o077
  ) {
    throw new Error('private_dev_state_required')
  }
  let value
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    throw new Error('private_dev_state_required')
  }
  if (!value || (value.version !== 1 && value.version !== 2 && value.version !== 3)) {
    throw new Error('private_dev_state_required')
  }
  if (
    typeof value.databaseName !== 'string' ||
    !/^intake_dev_[a-f0-9]{32}$/.test(value.databaseName)
  ) {
    throw new Error('owned_dev_database_required')
  }
  if (value.blobRoot !== join(root, 'retained/blobs')) {
    throw new Error('blob_root_refused')
  }
  const targetKind =
    value.target && typeof value.target.kind === 'string' ? value.target.kind : undefined
  return {
    databaseName: value.databaseName,
    blobRoot: value.blobRoot,
    targetKind,
    developmentOrigin: await developmentOrigin(value),
  }
}

async function connectAdmin(settings, databaseName) {
  if (!/^intake_dev_[a-f0-9]{32}$/.test(databaseName)) {
    throw new Error('owned_dev_database_required')
  }
  const identity = await import(pathToFileURL(join(intake, 'src/dev/pg-identity.ts')).href)
  const url = await identity.developmentAdmin(settings)
  url.pathname = `/${databaseName}`
  const { Client } = requirePg('pg')
  const client = new Client({ connectionString: url.toString() })
  await client.connect()
  return client
}

function publicError(error) {
  const message = typeof error?.message === 'string' ? error.message : ''
  if (/^[a-z0-9_]+$/.test(message)) {
    return message
  }
  return 'batch_wipe_failed'
}

/** Plans, and with `write` runs, the wipe of the app `state` describes, on an open connection. */
async function wipeApp({ client, root, state, ...options }) {
  const catalog = await loadCatalog(client)
  const plan = batchWipePlan(catalog)
  const counts = plan.conflicts.length > 0 ? new Map() : await countRows(client, plan.wipe)
  return runBatchWipe({
    databaseName: state.databaseName,
    targetKind: state.targetKind,
    blobRoot: state.blobRoot,
    catalog,
    counts,
    blobFiles: await countBlobFiles(state.blobRoot),
    readCatalog: () => loadCatalog(client),
    transact: (work) => transact(client, work),
    removeBlobs: removeBlobResidue,
    root,
    readWitnesses: () => inspectWitnesses(root, state.developmentOrigin),
    setAside: () => setWitnessesAside(root),
    ...options,
  })
}

async function main() {
  const major = Number(process.versions.node.split('.')[0])
  if (major !== 24) {
    throw new Error('pinned_node_24_required')
  }
  const args = parseWipeArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(USAGE)
    return
  }
  const settings = await savedServerEnvironment()
  const root = await appStateRoot(settings)
  const state = await readAppRecord(root)
  const running = await supervisorRunning(root)
  const client = await connectAdmin(settings, state.databaseName)
  try {
    await wipeApp({
      client,
      root,
      state,
      write: args.write,
      appRunning: running,
      appPauses: running && (await pauseSocket(root)) !== undefined,
      holdApp: () => pauseAndHold(root),
      log: (line) => process.stdout.write(line),
    })
  } finally {
    await client.end()
  }
}

if (require.main === module) {
  main().catch((error) => {
    if (error instanceof DevelopmentSettingsError) {
      process.stderr.write(`${settingsRefusalLines(error).join('\n')}\n`)
      process.exitCode = 1
      return
    }
    process.stderr.write(`${refusalLines(error, publicError(error)).join('\n')}\n`)
    process.exitCode = 1
  })
}

module.exports = {
  HISTORY_SQL,
  KEPT_TABLES,
  RESIDUE_TABLES,
  batchWipePlan,
  countBlobFiles,
  countSql,
  formatReport,
  holdDevelopmentApp,
  parseWipeArgs,
  pauseRunningApp,
  readAppRecord,
  removeBlobResidue,
  runBatchWipe,
  truncateSql,
  wipeApp,
}
