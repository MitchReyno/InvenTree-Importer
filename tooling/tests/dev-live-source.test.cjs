const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const {
  mkdirSync,
  mkdtempSync,
  renameSync,
  realpathSync,
  rmSync,
  writeFileSync,
  unlinkSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const {
  LiveSourceError,
  SOURCE_PATHS,
  requireMainSource,
  requireSameSource,
  watchLiveSource,
} = require('../dev/live-source.cjs')

// No hook, signing or user setting of the machine reaches these repositories.
const ENV = {
  PATH: process.env.PATH,
  HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}
const FILES = {
  '.gitignore': 'node_modules/\ndist/\n',
  '.node-version': '24\n',
  'package.json': '{}\n',
  'pnpm-lock.yaml': 'lockfileVersion: 9\n',
  'pnpm-workspace.yaml': 'packages: []\n',
  'README.md': 'Guide\n',
  'frontend/src/App.tsx': 'export {}\n',
  'contracts/src/index.ts': 'export {}\n',
  'intake-server/src/main.ts': 'export {}\n',
  'intake-server/src/main.test.ts': 'export {}\n',
  'intake-server/tests/support/manual.ts': 'export {}\n',
  'media-decoder/src/main.ts': 'export {}\n',
  'tooling/dev.cjs': '\n',
}

/** A checkout whose first commit is on `origin/main`. */
function checkout(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bench-live-source-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { env: ENV, encoding: 'utf8' }).trim()
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  git('init', '--quiet', '--initial-branch=main')
  for (const [name, text] of Object.entries(FILES)) {
    write(name, text)
  }
  const commit = (message) => {
    git('add', '--all')
    git('commit', '--quiet', '--message', message)
    return git('rev-parse', 'HEAD')
  }
  const first = commit('first')
  git('update-ref', 'refs/remotes/origin/main', first)
  return { root, git, write, commit, first }
}

const refusedWith = (code) => (error) => error instanceof LiveSourceError && error.message === code

test('a clean checkout of a commit on main is accepted, also when main has moved on', async (t) => {
  const { root, git, write, commit, first } = checkout(t)
  assert.equal((await requireMainSource(root, ENV)).commit, first)
  write('tooling/dev.cjs', 'later\n')
  git('update-ref', 'refs/remotes/origin/main', commit('second'))
  git('checkout', '--quiet', '--detach', first)
  assert.equal((await requireMainSource(root, ENV)).commit, first)
})

test('changed, staged, deleted and untracked source is refused and named', async (t) => {
  const { root, git, write } = checkout(t)
  const restore = () => {
    git('reset', '--quiet', '--hard')
    git('clean', '--quiet', '--force', '-d')
  }
  const changes = {
    'intake-server/src/main.ts': () => write('intake-server/src/main.ts', 'changed\n'),
    'frontend/src/App.tsx': () => {
      write('frontend/src/App.tsx', 'staged\n')
      git('add', '--all')
    },
    'media-decoder/src/main.ts': () => unlinkSync(join(root, 'media-decoder/src/main.ts')),
    'contracts/src/new.ts': () => write('contracts/src/new.ts', 'untracked\n'),
    'pnpm-lock.yaml': () => write('pnpm-lock.yaml', 'lockfileVersion: 10\n'),
    'intake-server/tests/support/manual.ts': () =>
      write('intake-server/tests/support/manual.ts', 'changed\n'),
  }
  for (const [name, change] of Object.entries(changes)) {
    change()
    await assert.rejects(requireMainSource(root, ENV), (error) => {
      assert.ok(refusedWith('live_app_source_changed')(error), name)
      assert.ok(error.details.includes(`  ${name}`), error.details.join('\n'))
      return true
    })
    restore()
  }
  await requireMainSource(root, ENV)
})

test('changes no start loads are allowed: tests, guides and ignored output', async (t) => {
  const { root, write } = checkout(t)
  const { digest } = await requireMainSource(root, ENV)
  write('intake-server/src/main.test.ts', 'changed\n')
  write('README.md', 'Changed\n')
  write('frontend/node_modules/pkg/index.js', 'installed\n')
  write('intake-server/dist/main.js', 'built\n')
  await requireMainSource(root, ENV)
  await requireSameSource(root, digest, ENV)
})

test('source that Git was told to overlook is refused like any other change', async (t) => {
  const { root, git, write } = checkout(t)
  for (const [on, off] of [
    ['--skip-worktree', '--no-skip-worktree'],
    ['--assume-unchanged', '--no-assume-unchanged'],
  ]) {
    git('update-index', on, 'frontend/src/App.tsx')
    await assert.rejects(requireMainSource(root, ENV), refusedWith('live_app_source_changed'), on)
    git('update-index', off, 'frontend/src/App.tsx')
  }
  await requireMainSource(root, ENV)
  write('.git/info/exclude', 'extra.ts\n')
  write('intake-server/src/extra.ts', 'hidden\n')
  await assert.rejects(requireMainSource(root, ENV), refusedWith('live_app_source_changed'))
  unlinkSync(join(root, 'intake-server/src/extra.ts'))
  await requireMainSource(root, ENV)
  write('tooling/generated/.gitignore', '*\n')
  write('tooling/generated/extra.cjs', 'hidden\n')
  await assert.rejects(requireMainSource(root, ENV), refusedWith('live_app_source_changed'))
})

test('a file name cannot send control characters to the terminal', async (t) => {
  const { root, write } = checkout(t)
  write('tooling/a\u001b]0;title\u0007.cjs', '\n')
  await assert.rejects(requireMainSource(root, ENV), (error) => {
    assert.ok(error.details.includes('  tooling/a?]0;title?.cjs'))
    return true
  })
})

test('a root file replaced by the same bytes is still watched', async (t) => {
  const { root, write } = checkout(t)
  const { digest } = await requireMainSource(root, ENV)
  let seen
  const change = new Promise((done) => (seen = done))
  const close = await watchLiveSource(root, digest, seen, { env: ENV, debounceMs: 20 })
  t.after(close)
  write('package.json.new', FILES['package.json'])
  renameSync(join(root, 'package.json.new'), join(root, 'package.json'))
  await delay(200)
  write('package.json', '{"changed":true}\n')
  assert.equal(await change, undefined)
})

test('a commit that is not on main is refused by its name', async (t) => {
  const { root, write, commit } = checkout(t)
  write('tooling/dev.cjs', 'mine\n')
  const mine = commit('unmerged')
  await assert.rejects(requireMainSource(root, ENV), (error) => {
    assert.ok(refusedWith('live_app_commit_not_on_main')(error))
    assert.match(error.details.join('\n'), new RegExp(mine.slice(0, 12)))
    return true
  })
})

test('without a fetched main, or outside a repository, nothing is assumed', async (t) => {
  const { root, git } = checkout(t)
  git('update-ref', '-d', 'refs/remotes/origin/main')
  await assert.rejects(requireMainSource(root, ENV), refusedWith('live_app_source_unreadable'))
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'bench-live-none-')))
  t.after(() => rmSync(bare, { recursive: true, force: true }))
  await assert.rejects(requireMainSource(bare, ENV), refusedWith('live_app_source_unreadable'))
})

test('a change made after the check is found before the runner starts', async (t) => {
  const { root, write } = checkout(t)
  const { digest } = await requireMainSource(root, ENV)
  await requireSameSource(root, digest, ENV)
  write('intake-server/src/late.ts', 'late\n')
  await assert.rejects(requireSameSource(root, digest, ENV), refusedWith('live_app_source_changed'))
})

test('any source change is reported once, and nothing else is', async (t) => {
  for (const name of [
    'intake-server/src/main.ts',
    'frontend/src/App.tsx',
    'tooling/dev.cjs',
    'pnpm-lock.yaml',
  ]) {
    const { root, write } = checkout(t)
    const { digest } = await requireMainSource(root, ENV)
    let reported = 0
    let seen
    const change = new Promise((done) => (seen = done))
    const close = await watchLiveSource(
      root,
      digest,
      (error) => {
        reported += 1
        seen(error)
      },
      { env: ENV, debounceMs: 20 },
    )
    t.after(close)
    write('intake-server/src/main.test.ts', 'changed\n')
    await delay(200)
    assert.equal(reported, 0, 'a test file')
    write(name, 'changed\n')
    assert.equal(await change, undefined, name)
    write(name, 'changed again\n')
    await delay(200)
    assert.equal(reported, 1, name)
  }
})

test('a change made before the watchers were ready is reported', async (t) => {
  const { root, write } = checkout(t)
  const { digest } = await requireMainSource(root, ENV)
  write('frontend/src/App.tsx', 'changed\n')
  let reported = 0
  const close = await watchLiveSource(root, digest, () => (reported += 1), { env: ENV })
  close()
  assert.equal(reported, 1)
})

test('every source path exists in this repository', () => {
  const repository = join(__dirname, '../..')
  const listed = execFileSync('git', ['-C', repository, 'ls-files', '--', ...SOURCE_PATHS], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\n')
  for (const path of SOURCE_PATHS) {
    assert.ok(
      listed.some((name) => name === path || name.startsWith(`${path}/`)),
      path,
    )
  }
})
