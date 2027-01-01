/**
 * `pnpm dev`'s saved runs: each service's redacted lines under `<state>/dev-logs/<run>/`.
 *
 * The log root must resolve outside the checkout, which the dev server can serve. Each run
 * directory holds an `owner` record, written first: the launcher's PID and start time, and its end
 * time once it stops cleanly. Retention removes only finished runs it can prove a launcher made,
 * never through a symlink. Saving never stops startup: a failure warns once and saves less.
 */
const fs = require('node:fs')
const { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm } = require('node:fs/promises')
const { dirname, join, relative, isAbsolute, sep } = require('node:path')

/** The most one service's file holds in a run, before its truncation line. */
const MAX_SERVICE_LOG_BYTES = 20 * 1024 * 1024
/** Finished runs kept; runs whose launcher is alive are kept as well. */
const KEPT_RUNS = 10
const RUN_NAME = /^run-\d{8}T\d{6}Z-[A-Za-z0-9]{6}$/
const SERVICE_NAME = /^[a-z][a-z0-9-]*$/
const TRUNCATED_LINE = '{"event":"dev_log_truncated"}\n'
const { O_CREAT, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY, O_APPEND } = fs.constants

/** Whether a process with this PID exists; one owned by another user still counts. */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function runStamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
}

// TODO(#856): a name starting with `..`, such as `..logs`, counts as outside.
function inside(path, parent) {
  const between = relative(parent, path)
  return between === '' || (!between.startsWith('..') && !isAbsolute(between))
}

/** `path` with its deepest existing ancestor resolved through any symlinks. */
async function realPathOf(path) {
  const missing = []
  let at = path
  while (true) {
    try {
      return join(await realpath(at), ...missing)
    } catch (error) {
      const parent = dirname(at)
      if (error.code !== 'ENOENT' || parent === at) {
        throw error
      }
      missing.unshift(at.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)))
      at = parent
    }
  }
}

/** The parsed `owner` record when it is a regular file holding one; otherwise undefined. */
async function readOwner(run) {
  const file = join(run, 'owner')
  let handle
  try {
    const entry = await lstat(file)
    if (!entry.isFile()) {
      return undefined
    }
    handle = await open(file, O_RDONLY | O_NOFOLLOW)
    const record = JSON.parse(await handle.readFile('utf8'))
    const started = Date.parse(record?.started_at)
    if (!Number.isInteger(record.pid) || record.pid <= 0 || Number.isNaN(started)) {
      return undefined
    }
    // TODO(#855): any string ended_at, even an empty one, counts as finished.
    return { pid: record.pid, started, ended: typeof record.ended_at === 'string' }
  } catch {
    return undefined
  } finally {
    await handle?.close()
  }
}

/** Writes `record` as the run's `owner`, replacing any earlier one without following a link. */
async function writeOwner(run, record, { replace }) {
  const target = join(run, 'owner')
  const file = replace ? join(run, 'owner.next') : target
  const handle = await open(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`)
  } finally {
    await handle.close()
  }
  if (replace) {
    await rename(file, target)
  }
}

/**
 * Removes all but the `keep` newest finished runs in `root`. A run is finished once its owner
 * record has an end time or its launcher is gone. Entries that are not run directories, and runs
 * with no valid owner record, are left; the latter are named in one warning when `warn` is given.
 */
async function pruneRuns(root, { keep, isAlive, warn }) {
  const finished = []
  const unproven = []
  for (const name of await readdir(root)) {
    if (!RUN_NAME.test(name)) {
      continue
    }
    const run = join(root, name)
    const entry = await lstat(run).catch((error) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (!entry?.isDirectory()) {
      continue
    }
    const owner = await readOwner(run)
    if (!owner) {
      unproven.push(name)
    } else if (owner.ended || !isAlive(owner.pid)) {
      finished.push({ run, name, started: owner.started })
    }
  }
  if (unproven.length > 0 && warn) {
    warn(
      `Dev logs: left ${unproven.join(', ')} in ${root}; no owner record shows a launcher made it. Remove it by hand.`,
    )
  }
  finished.sort((a, b) => b.started - a.started || b.name.localeCompare(a.name))
  for (const { run } of finished.slice(keep)) {
    // `rm` unlinks symlinks inside the run rather than following them.
    await rm(run, { recursive: true, force: true })
  }
}

/** One service's file: appended to across restarts, up to `maxBytes`, then one truncation line. */
function serviceSink(path, { maxBytes, warn, name }) {
  let fd
  let written = 0
  let stopped = false

  function stopAfter(error) {
    stopped = true
    warn(`Dev logs: stopped saving ${name}.log after a write error (${error.code ?? 'unknown'}).`)
  }

  return {
    write(line) {
      if (stopped) {
        return
      }
      try {
        fd ??= fs.openSync(path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
        const text = `${line}\n`
        const bytes = Buffer.byteLength(text)
        // TODO(#857): the truncation line is written on top of the cap.
        if (written + bytes > maxBytes) {
          fs.writeSync(fd, TRUNCATED_LINE)
          stopped = true
          return
        }
        fs.writeSync(fd, text)
        written += bytes
      } catch (error) {
        stopAfter(error)
      }
    },

    close() {
      stopped = true
      if (fd !== undefined) {
        fs.closeSync(fd)
        fd = undefined
      }
    },
  }
}

const NO_SINK = Object.freeze({ write() {}, close() {} })

/** Saved logs that save nothing, for a root that was refused or could not be written. */
function unsaved() {
  return { runDirectory: undefined, sink: () => NO_SINK, finish: async () => {} }
}

/** The verified log root, or undefined after one warning. */
async function logRoot(stateDirectory, repository, warn) {
  const root = join(stateDirectory, 'dev-logs')
  try {
    const checkout = await realpath(repository)
    // Checked before anything is created, and again on the real path once it exists.
    if (inside(await realPathOf(root), checkout)) {
      warn(`Dev logs are not saved: ${root} is inside the checkout.`)
      return undefined
    }
    await mkdir(root, { recursive: true, mode: 0o700 })
    const real = await realpath(root)
    const entry = await lstat(real)
    if (inside(real, checkout) || !entry.isDirectory() || entry.uid !== process.getuid?.()) {
      warn(`Dev logs are not saved: ${root} is inside the checkout or not this user's directory.`)
      return undefined
    }
    return real
  } catch (error) {
    warn(`Dev logs are not saved: ${root} could not be used (${error.code ?? 'unknown'}).`)
    return undefined
  }
}

/**
 * Opens this launcher's run under `<stateDirectory>/dev-logs`, after pruning older runs. The
 * result's `sink(service)` is what `launch` writes a service's lines to; `finish()` records the
 * clean stop and prunes again.
 */
async function openSavedLogs({
  stateDirectory,
  repository,
  warn,
  now = () => new Date(),
  maxBytes = MAX_SERVICE_LOG_BYTES,
  keep = KEPT_RUNS,
  isAlive = processAlive,
  pid = process.pid,
}) {
  const root = await logRoot(stateDirectory, repository, warn)
  if (!root) {
    return unsaved()
  }
  // Runs with no owner record are named at start only, once per launch.
  const prune = async ({ named }) => {
    try {
      await pruneRuns(root, { keep, isAlive, warn: named ? warn : undefined })
    } catch (error) {
      warn(`Dev logs: could not remove old runs in ${root} (${error.code ?? 'unknown'}).`)
    }
  }
  await prune({ named: true })
  const startedAt = now()
  let run
  try {
    run = await mkdtemp(join(root, `run-${runStamp(startedAt)}-`))
    await writeOwner(run, { pid, started_at: startedAt.toISOString() }, { replace: false })
  } catch (error) {
    warn(`Dev logs are not saved: no run directory in ${root} (${error.code ?? 'unknown'}).`)
    return unsaved()
  }
  const sinks = new Map()
  let finished = false
  return {
    runDirectory: run,

    sink(service) {
      if (finished || !SERVICE_NAME.test(service)) {
        return NO_SINK
      }
      let sink = sinks.get(service)
      if (!sink) {
        sink = serviceSink(join(run, `${service}.log`), { maxBytes, warn, name: service })
        sinks.set(service, sink)
      }
      return sink
    },

    async finish() {
      if (finished) {
        return
      }
      finished = true
      for (const sink of sinks.values()) {
        sink.close()
      }
      try {
        await writeOwner(
          run,
          { pid, started_at: startedAt.toISOString(), ended_at: now().toISOString() },
          { replace: true },
        )
      } catch (error) {
        warn(`Dev logs: could not record the end of ${run} (${error.code ?? 'unknown'}).`)
        return
      }
      await prune({ named: false })
    },
  }
}

module.exports = { openSavedLogs, MAX_SERVICE_LOG_BYTES }
