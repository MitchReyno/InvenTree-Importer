/**
 * A live app writes to a real InvenTree, so it runs only source that is on `main`, and stops when
 * that source changes. One list of files serves both.
 */
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { watch } = require('node:fs')
const { readFile, readlink, lstat } = require('node:fs/promises')
const { join } = require('node:path')
const { promisify } = require('node:util')

const run = promisify(execFile)

/** Everything the app, its packages and its tooling load. */
const SOURCE_PATHS = [
  'frontend',
  'contracts',
  'intake-server',
  'media-decoder',
  'tooling',
  '.node-version',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
]
/** No start loads these. Test support stays, because setup loads some of it. */
const TEST_FILE = /\.(?:test|spec)\.[^./]+$/
const MAX_NAMED_FILES = 5
const GIT_OUTPUT_BYTES = 64 * 1024 * 1024

/** A refusal with the lines that explain it. */
class LiveSourceError extends Error {
  /** @param {string} code @param {string[]} details */
  constructor(code, details = []) {
    super(code)
    this.details = details
  }
}

async function git(repository, args, env) {
  const { stdout } = await run('git', ['-C', repository, ...args], {
    env,
    maxBuffer: GIT_OUTPUT_BYTES,
  })
  return stdout
}

const names = (output) => output.split('\0').filter((name) => name && !TEST_FILE.test(name))

/** What working in a checkout leaves beside its source: dependencies, output, caches and logs. */
const NOT_SOURCE = [
  'node_modules',
  '/frontend/dist/',
  '/intake-server/dist/',
  '/frontend/.screenshots/',
  '*.tsbuildinfo',
  '__pycache__/',
  '.ruff_cache/',
  'pnpm-debug.log*',
  '.DS_Store',
]

/** Source Git doesn't track. No ignore file is read, since an uncommitted one could hide source. */
async function untrackedFiles(repository, env) {
  const excluded = NOT_SOURCE.map((pattern) => `--exclude=${pattern}`)
  const list = ['ls-files', '-z', '--others', ...excluded, '--']
  return names(await git(repository, [...list, ...SOURCE_PATHS], env))
}

/** Tracked and untracked source. */
async function sourceFiles(repository, env) {
  const tracked = names(
    await git(repository, ['ls-files', '-z', '--cached', '--', ...SOURCE_PATHS], env),
  )
  return [...new Set([...tracked, ...(await untrackedFiles(repository, env))])].sort()
}

/** The file's own bytes, or where a link points, so a link swapped for a file is a change. */
async function contents(path) {
  try {
    const stat = await lstat(path)
    return stat.isSymbolicLink() ? `link:${await readlink(path)}` : await readFile(path)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return 'missing'
    }
    throw error
  }
}

/** One digest of every source file's name and bytes. */
async function sourceDigest(repository, env) {
  const hash = createHash('sha256')
  for (const name of await sourceFiles(repository, env)) {
    const bytes = await contents(join(repository, name))
    hash.update(`${name}\0${bytes.length}\0`)
    hash.update(bytes)
  }
  return hash.digest('hex')
}

/**
 * Changed, staged and untracked source, and any file Git was told not to check for changes
 * (`assume-unchanged` shows as a lower-case tag, `skip-worktree` as `S`).
 */
async function changedFiles(repository, env) {
  const status = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--']
  const changed = names(await git(repository, [...status, ...SOURCE_PATHS], env))
  const tagged = names(await git(repository, ['ls-files', '-z', '-v', '--', ...SOURCE_PATHS], env))
  const unchecked = tagged.filter((entry) => /^[a-zS]/.test(entry))
  return [
    ...changed.map((entry) => entry.slice(3)),
    ...unchecked.map((entry) => entry.slice(2)),
    ...(await untrackedFiles(repository, env)),
  ]
}

async function commitOnMain(repository, commit, env) {
  try {
    await git(repository, ['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main'], env)
    return true
  } catch (error) {
    // 1 is "not an ancestor". Anything else, such as no such ref, is not an answer.
    if (error.code === 1) {
      return false
    }
    throw error
  }
}

/**
 * Refuses unless the source is exactly a commit on `origin/main`, as last fetched. The digest is
 * taken before Git is asked, so a change made during the check shows in a later comparison.
 */
async function requireMainSource(repository, env) {
  let found
  try {
    const digest = await sourceDigest(repository, env)
    const changed = await changedFiles(repository, env)
    const commit = (await git(repository, ['rev-parse', '--verify', 'HEAD'], env)).trim()
    found = { digest, changed, commit, onMain: await commitOnMain(repository, commit, env) }
  } catch (error) {
    throw Object.assign(
      new LiveSourceError('live_app_source_unreadable', [
        'Git could not say whether this checkout is on origin/main. Run `git fetch origin` in it.',
      ]),
      { cause: error },
    )
  }
  if (found.changed.length > 0) {
    const more = found.changed.length - MAX_NAMED_FILES
    throw new LiveSourceError('live_app_source_changed', [
      'A live app runs only code that is on main. These files have changes that are not:',
      ...found.changed
        .slice(0, MAX_NAMED_FILES)
        .map((name) => `  ${name.replace(/\p{Cc}/gu, '?')}`),
      ...(more > 0 ? [`  and ${more} more`] : []),
    ])
  }
  if (!found.onMain) {
    throw new LiveSourceError('live_app_commit_not_on_main', [
      `A live app runs only code that is on main. This checkout is at ${found.commit.slice(0, 12)}, which is not on origin/main as last fetched.`,
    ])
  }
  return { digest: found.digest, commit: found.commit }
}

/** Refuses when the source is no longer what `requireMainSource` checked. */
async function requireSameSource(repository, digest, env) {
  if ((await sourceDigest(repository, env)) !== digest) {
    throw new LiveSourceError('live_app_source_changed', [
      'Source changed while the live app was starting. Nothing was written. Start it again.',
    ])
  }
}

/**
 * Calls `changed` once, when any source file differs from `digest` or can no longer be watched.
 * Filesystem events are only hints, as for the development watcher.
 */
async function watchLiveSource(repository, digest, changed, { env, debounceMs = 200 } = {}) {
  let done = false
  let timer
  const watchers = []
  function close() {
    done = true
    clearTimeout(timer)
    for (const watcher of watchers) {
      watcher.close()
    }
  }
  function stop(error) {
    if (!done) {
      close()
      changed(error)
    }
  }
  function add(path, options, relevant, hint) {
    const watcher = watch(path, options, (_event, name) => {
      if (relevant(name?.toString())) {
        hint()
      }
    })
    watcher.on('error', stop)
    watchers.push(watcher)
  }
  async function check() {
    try {
      if ((await sourceDigest(repository, env)) !== digest) {
        stop()
      }
    } catch (error) {
      stop(error)
    }
  }
  try {
    const hint = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void check(), debounceMs)
    }
    // Root files are watched through their directory: a watched file is lost once it is replaced.
    const rootFiles = SOURCE_PATHS.filter((path) => path.includes('.'))
    add(repository, { recursive: false }, (name) => !name || rootFiles.includes(name), hint)
    for (const path of SOURCE_PATHS.filter((entry) => !rootFiles.includes(entry))) {
      const relevant = (name) => !name || !/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(name)
      add(join(repository, path), { recursive: true }, relevant, hint)
    }
  } catch (error) {
    close()
    throw error
  }
  // Covers what changed before the watchers were in place.
  await check()
  return close
}

module.exports = {
  LiveSourceError,
  SOURCE_PATHS,
  requireMainSource,
  requireSameSource,
  sourceDigest,
  watchLiveSource,
}
