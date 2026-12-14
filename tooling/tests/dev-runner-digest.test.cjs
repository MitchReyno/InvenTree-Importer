const test = require('node:test')
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const {
  chmod,
  link,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { promisify } = require('node:util')
const {
  contextFiles,
  copySources,
  digestInputs,
  ignoreMatcher,
  sourceDigest,
} = require('../dev/runner-digest.cjs')

const execFileAsync = promisify(execFile)

const REPOSITORY = resolve(__dirname, '../..')

/** The text of the stages from `first` up to, not including, `next` (or the end). */
function stageText(text, first, next) {
  const start = text.indexOf(` AS ${first}\n`)
  const end = next ? text.indexOf(` AS ${next}\n`) : text.length
  assert.ok(start >= 0 && end > start, `${first}..${next}`)
  return text.slice(text.lastIndexOf('\n', start) + 1, text.lastIndexOf('\n', end))
}

test('the digest covers every COPY source of the stages the runner build runs', async () => {
  const inputs = await digestInputs(REPOSITORY)
  const covered = (path) => inputs.some((input) => path === input || path.startsWith(`${input}/`))
  const images = join(REPOSITORY, 'tooling/deployment/images')
  const app = await readFile(join(images, 'app.Dockerfile'), 'utf8')
  const runner = await readFile(join(images, 'runner.Dockerfile'), 'utf8')
  // Picked by hand: the app image up to its runtime stage less the UI stage, and the runner's
  // base stages without the test-only ones.
  const built = {
    'app.Dockerfile': stageText(app, 'workspace', 'ui') + stageText(app, 'dependencies', 'app'),
    'runner.Dockerfile': stageText(runner, 'app', 'controlled-provider'),
  }
  for (const [dockerfile, text] of Object.entries(built)) {
    // Read independently of the parser: each COPY line without --from, minus its destination.
    for (const line of text
      .split('\n')
      .filter((entry) => /^COPY\s/.test(entry) && !/--from=/.test(entry))) {
      const words = line
        .split(/\s+/)
        .slice(1)
        .filter((word) => !word.startsWith('--'))
      for (const source of words.slice(0, -1)) {
        assert.ok(covered(source.replace(/\/$/, '')), `${dockerfile}: ${source}`)
      }
    }
    assert.ok(inputs.includes(`tooling/deployment/images/${dockerfile}`))
    assert.ok(inputs.includes(`tooling/deployment/images/${dockerfile}.dockerignore`))
  }
  for (const file of ['package.json', 'package-lock.json', 'CODEX-LICENSE', 'CODEX-NOTICE']) {
    assert.ok(inputs.includes(`tooling/deployment/guest/${file}`), file)
  }
  // The UI and test fixtures are not in the runner, so editing them leaves it current.
  assert.ok(!covered('frontend/src/main.tsx'))
  assert.ok(!covered('intake-server/tests/fixtures/session-agent.cjs'))
})

test("the runner's default command starts the guest from its bundle, and no later stage changes it", async () => {
  const runner = await readFile(
    join(REPOSITORY, 'tooling/deployment/images/runner.Dockerfile'),
    'utf8',
  )
  const personal =
    stageText(runner, 'runner', 'controlled-provider') + stageText(runner, 'personal')
  const commands = personal.split('\n').filter((line) => /^(CMD|ENTRYPOINT)\s/.test(line))
  assert.deepEqual(commands, [
    'CMD ["node","--no-experimental-strip-types","--enable-source-maps","dist/guest/guest-main.mjs"]',
  ])
})

test('the guest bundle build script is a runner input, so editing it refreshes the runner', async () => {
  const inputs = await digestInputs(REPOSITORY)
  assert.ok(inputs.includes('intake-server/scripts/build-guest.cjs'), inputs.join('\n'))
})

test("a build stage's script, copied out with --from, changes the runner's digest", async (t) => {
  const { root, write } = await repository(t)
  await write(
    'tooling/deployment/images/runner.Dockerfile',
    'FROM app AS app\nFROM app AS guest-build\nCOPY scripts/build.cjs /build.cjs\n' +
      'FROM tools AS personal\nCOPY --from=app /app /app\nCOPY --from=guest-build /dist /dist\n',
  )
  await write('scripts/build.cjs', 'module.exports = 1\n')
  const first = await sourceDigest(root)
  await write('scripts/build.cjs', 'module.exports = 2\n')
  assert.notEqual(await sourceDigest(root), first)
})

test("a target's sources follow its base stages and the stages it copies from, and no other", () => {
  const text = [
    'ARG BASE',
    'FROM node AS deps',
    'COPY package.json ./',
    'FROM deps AS ui',
    'COPY frontend frontend',
    'FROM python AS tools',
    'COPY tools tools',
    'FROM python AS runtime',
    'COPY --from=deps /app /app',
    // A stage numbered from 0: this is `ui`.
    'COPY --from=1 /x /x',
    'COPY src src',
    'FROM runtime AS app',
    'COPY --from=ui /dist /dist',
  ].join('\n')
  assert.deepEqual(copySources(text, 'runtime').sort(), ['frontend', 'package.json', 'src'])
  assert.deepEqual(copySources(text, 'app').sort(), ['frontend', 'package.json', 'src'])
  assert.deepEqual(copySources(text, 'deps'), ['package.json'])
  assert.throws(() => copySources(text, 'missing'), { message: 'runner_digest_unknown_target' })
})

test('stage names match without regard to case, as BuildKit matches them', () => {
  const text = 'FROM node AS Deps\nCOPY lock lock\nFROM python AS runtime\nCOPY --from=DEPS /a /a\n'
  assert.deepEqual(copySources(text, 'RUNTIME'), ['lock'])
})

test('a stage named through a global ARG default is followed; an ARG with none is an image', () => {
  const text = [
    'ARG BASE=assets',
    'ARG EXTERNAL',
    'FROM node AS assets',
    'COPY payload /payload',
    'FROM ${BASE} AS runtime',
    'FROM ${EXTERNAL} AS app',
    'COPY --from=$BASE /payload /payload',
  ].join('\n')
  assert.deepEqual(copySources(text, 'runtime'), ['payload'])
  assert.deepEqual(copySources(text, 'app'), ['payload'])
  const chained = 'ARG BASE=assets\nARG SELECTED=${BASE}\n' + text.split('\n').slice(1).join('\n')
  assert.deepEqual(
    copySources(
      chained.replace('FROM ${BASE} AS runtime', 'FROM ${SELECTED} AS runtime'),
      'runtime',
    ),
    ['payload'],
  )
})

test('a heredoc, whose body could read as instructions, is refused', () => {
  const text = 'FROM node AS runtime\nRUN <<EOF\nFROM other AS x\nEOF\nCOPY payload /payload\n'
  assert.throws(() => copySources(text, 'runtime'), {
    message: 'runner_digest_unsupported_heredoc',
  })
})

test('a RUN mount, which can read another stage or the context, is refused', () => {
  const text = 'FROM node AS deps\nFROM node AS runtime\nRUN --mount=from=deps,target=/d true\n'
  assert.throws(() => copySources(text, 'runtime'), { message: 'runner_digest_unsupported_mount' })
})

test('COPY sources skip stage copies and keep every source before the destination', () => {
  const text = [
    'FROM base AS one',
    'COPY --from=uv /uv /usr/local/bin/uv',
    'COPY package.json pnpm-lock.yaml ./',
    'COPY --chmod=0555 fixtures/agent.cjs /opt/agent.cjs',
    'COPY frontend/ frontend',
    'RUN echo COPY not-a-copy',
  ].join('\n')
  assert.deepEqual(copySources(text), [
    'package.json',
    'pnpm-lock.yaml',
    'fixtures/agent.cjs',
    'frontend',
  ])
})

test('ignore patterns follow Docker: root-anchored names, ** across directories, last match wins', () => {
  const ignore = ignoreMatcher(
    [
      '# a comment',
      '**',
      '!backend/',
      '**/__pycache__/',
      '!/docs/*.md',
      'docs/secret?.md',
      'node_modules',
      '!keep/**/*.txt',
    ].join('\n'),
  )
  const sent = (path) => !ignore.ignored(path)
  assert.ok(!sent('README.md'))
  // A re-included directory sends what is under it.
  assert.ok(sent('backend/src/app.py'))
  assert.ok(!sent('backend/src/__pycache__/app.cpython-313.pyc'))
  assert.ok(sent('docs/guide.md'))
  assert.ok(!sent('docs/nested/guide.md'), '* stays within one directory')
  assert.ok(!sent('docs/secret1.md'))
  assert.ok(sent('keep/a/b/notes.txt'))
  // Without **, a pattern names a path from the context root only.
  const rootOnly = ignoreMatcher('node_modules\n')
  assert.ok(rootOnly.ignored('node_modules/x.js'))
  assert.ok(!rootOnly.ignored('src/node_modules/x.js'))
  // A leading ** with no other wildcard is a suffix match, as in Moby.
  const suffix = ignoreMatcher('**\n!**.ts\n')
  assert.ok(!suffix.ignored('src/main.ts'))
  assert.ok(suffix.ignored('src/main.js'))
  assert.ok(!ignoreMatcher('**/cache\n').ignored('mycache'))
  assert.ok(ignoreMatcher('**/cache\n').ignored('cache/x'))
  // A trailing ** after a literal is a prefix match.
  assert.ok(ignoreMatcher('build/**\n').ignored('build/out.js'))
  assert.ok(!ignoreMatcher('build/**\n').ignored('builder/out.js'))
  // A walk goes into an ignored directory only where a later pattern could send something.
  assert.ok(ignore.mayReinclude('keep'))
  assert.ok(!ignore.mayReinclude('frontend'))
  // Only a re-including pattern after the one that excluded a directory can send what it holds.
  const allowlist = ignoreMatcher('**\n!backend\n!backend/src/**\n**/.env*\n')
  assert.ok(!allowlist.mayReinclude('backend/src/.env-cache'))
  // As Moby reads the file: a BOM dropped, and only a `#` in the first column a comment.
  const comments = ignoreMatcher('﻿first\n# comment\n  #scratch\n')
  assert.ok(comments.ignored('first'))
  assert.ok(comments.ignored('#scratch'))
  assert.ok(!comments.ignored('# comment'))
  // Go's `.` excludes only a newline, so `**` spans a carriage return.
  assert.ok(!ignoreMatcher('**\n!src/**/keep?.txt\n').ignored('src/a\rb/keep1.txt'))
  // `^` keeps its meaning in a class, and `?` is one character, outside the BMP too.
  const negated = ignoreMatcher('config/[^a]*.yaml\n')
  assert.ok(!negated.ignored('config/a.yaml'))
  assert.ok(negated.ignored('config/b.yaml'))
  assert.ok(!ignoreMatcher('**\n!x?.txt\n').ignored('x\u{1F9EA}.txt'))
  // An escaped `-` in a class is a hyphen, not a range.
  const hyphen = ignoreMatcher('config/[a\\-z].yaml\n')
  for (const name of ['a', '-', 'z']) {
    assert.ok(hyphen.ignored(`config/${name}.yaml`), name)
  }
  assert.ok(!hyphen.ignored('config/m.yaml'))
  // Moby's reader drops a leading `/` before its matcher reads `!`.
  const slashed = ignoreMatcher('src/.env*\n/!src/.env.example\n')
  assert.ok(!slashed.ignored('src/.env.example'))
  assert.ok(slashed.ignored('src/.env'))
  // Go's regexp reads `\\t` as a tab, so an escaped letter is refused rather than guessed.
  assert.throws(() => ignoreMatcher('src/\\temp.ts\n'), {
    message: 'runner_digest_unsupported_pattern',
  })
})

test('a comment ending in a backslash continues nothing', () => {
  assert.deepEqual(copySources('FROM node\n# the C:\\ drive\nCOPY package.json /app/\n'), [
    'package.json',
  ])
})

test('only leading words are COPY flags', () => {
  // BuildKit stops reading flags at the first source, so this is a stage copy no longer.
  assert.deepEqual(copySources('FROM node\nCOPY package.json --from=local /app/\n'), [
    'package.json',
    '--from=local',
  ])
})

test('a FROM naming a build-supplied ARG is an image; another expression is refused', () => {
  assert.deepEqual(copySources('ARG APP_IMAGE\nFROM ${APP_IMAGE} AS app\nCOPY a /a\n', 'app'), [
    'a',
  ])
  const fallback =
    'ARG BASE=x\nFROM node AS workspace\nCOPY w /w\nFROM ${BASE:-workspace} AS runtime\n'
  assert.throws(() => copySources(fallback, 'runtime'), {
    message: 'runner_digest_unsupported_from',
  })
})

test('a continued line follows on directly, without a space between', () => {
  assert.deepEqual(copySources('FROM node\nCOPY backend/s\\\nrc /app/\n'), ['backend/src'])
  assert.deepEqual(copySources('FROM node\nCOPY a \\\n  b /opt\n'), ['a', 'b'])
  assert.deepEqual(copySources('# escape=\\\nFROM node\nCOPY a /opt\n'), ['a'])
})

test('a re-inclusion with an anchor still lets the walk into its directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-anchor-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'keep'))
  await writeFile(join(root, 'keep/file.txt'), 'x\n')
  const ignore = ignoreMatcher('**\n!^keep/*.txt\n')
  assert.deepEqual(await contextFiles(root, '', ['.'], ignore), ['keep', 'keep/file.txt'])
})

test('a comment inside a continued COPY is skipped, as BuildKit skips it', () => {
  assert.deepEqual(copySources('FROM node\nCOPY \\\n# dependency manifest\n\npackage.json ./\n'), [
    'package.json',
  ])
})

test('the context listing skips ignored directories and follows re-included paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-context-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const path of [
    'ctx/a.txt',
    'ctx/deep/node_modules/x.js',
    'ctx/deep/keep.txt',
    'ctx/b.md',
    'ctx/other/kept.txt',
  ]) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), path)
  }
  const ignore = ignoreMatcher('*\n!deep\n**/node_modules\n!other/kept.txt\n')
  const listed = async (paths) => (await contextFiles(root, 'ctx', paths, ignore)).sort()
  // `other` is excluded, but Docker recreates it for the file re-included under it.
  assert.deepEqual(await listed(['.']), [
    'ctx/deep',
    'ctx/deep/keep.txt',
    'ctx/other',
    'ctx/other/kept.txt',
  ])
  assert.deepEqual(await listed(['missing']), [])
})

test('a COPY source through a link is refused; a link inside a copied directory is listed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-links-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'dir'))
  await writeFile(join(root, 'target.txt'), 'a\n')
  await symlink('target.txt', join(root, 'LICENSE'))
  await symlink('../target.txt', join(root, 'dir/link'))
  await symlink('dir', join(root, 'linked'))
  const none = ignoreMatcher('')
  assert.deepEqual(await contextFiles(root, '', ['dir'], none), ['dir', 'dir/link'])
  for (const path of ['LICENSE', 'linked/link']) {
    await assert.rejects(contextFiles(root, '', [path], none), {
      message: 'runner_digest_unsupported_copy',
    })
  }
})

test('COPY sources are paths from the context root, however they are spelt', () => {
  for (const spelling of ['LICENSE', '/LICENSE', './LICENSE', '././LICENSE', 'docs/../LICENSE']) {
    assert.deepEqual(copySources(`COPY ${spelling} /LICENSE`), ['LICENSE'], spelling)
  }
  assert.deepEqual(copySources('COPY ./ /app'), ['.'])
  assert.deepEqual(copySources('COPY ../outside /opt'), ['outside'])
})

test("the app's allowlist sends LICENSE, so a COPY of it is an input", async () => {
  const allowlist = await readFile(
    join(__dirname, '../deployment/images/app.Dockerfile.dockerignore'),
    'utf8',
  )
  assert.ok(!ignoreMatcher(allowlist).ignored('LICENSE'))
})

test('a COPY form the parser cannot read is refused rather than skipped', () => {
  for (const line of [
    'ADD archive.tar /opt',
    'COPY ["a b", "/opt"]',
    'COPY $SOURCE /opt',
    'COPY backend/config/*.yaml /opt',
    'COPY src/file?.ts /opt',
    'COPY onlyone',
    '\uFEFF# escape=`\nFROM node\nCOPY a /opt',
    'FROM node AS base\nONBUILD COPY extras/ /extras/',
    'FROM node\nRUN cat 3<<EOF\nCOPY notes.txt /notes.txt\nEOF',
    '# escape=`\nFROM node\nCOPY a `\n  /opt',
    'COPY CODEX-LICENSE "CODEX-NOTICE" /usr/share/doc/codex/',
    "COPY 'a b' /opt",
    'COPY a\\ b /opt',
    // Without a target too: a mount reads files no COPY names.
    'FROM node\nRUN --mount=type=bind,source=setup.sh,target=/setup.sh sh /setup.sh',
  ]) {
    assert.throws(() => copySources(line), { message: /^runner_digest_unsupported_/ }, line)
  }
})

/** A small Git repository shaped like the runner's build inputs. */
async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), 'runner-digest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const write = async (path, content) => {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), content)
  }
  await write(
    'tooling/deployment/images/app.Dockerfile',
    'FROM node AS ui\nCOPY ui ui\nFROM node AS runtime\nCOPY src src\nFROM runtime AS app\nCOPY --from=ui /ui /ui\n',
  )
  await write('tooling/deployment/images/app.Dockerfile.dockerignore', '**/node_modules\n')
  await write(
    'tooling/deployment/images/runner.Dockerfile',
    'FROM app AS app\nFROM tools AS personal\nCOPY --from=app /app /app\n',
  )
  await write('ui/main.tsx', 'export {}\n')
  await write('tooling/deployment/images/runner.Dockerfile.dockerignore', '\n')
  await write('tooling/deployment/guest/Dockerfile', 'FROM node\nCOPY package.json ./\n')
  await write('src/main.ts', 'export {}\n')
  await write('.gitignore', 'src/*.local.ts\n')
  return { root, write }
}

test('the digest follows edits, Dockerfile ignore files and new sources, not Docker-ignored files', async (t) => {
  const { root, write } = await repository(t)
  const first = await sourceDigest(root)
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(await sourceDigest(root), first)

  await write('src/node_modules/x/index.js', 'not sent')
  assert.equal(await sourceDigest(root), first)

  // Git ignores it, but the build context sends it and the stage copies it.
  await write('src/adapter.local.ts', 'export {}\n')
  const gitIgnored = await sourceDigest(root)
  assert.notEqual(gitIgnored, first)
  await write('src/adapter.local.ts', 'export const changed = true\n')
  assert.notEqual(await sourceDigest(root), gitIgnored)
  await rm(join(root, 'src/adapter.local.ts'))
  assert.equal(await sourceDigest(root), first)

  // Only the full app stage copies the UI; the runner is built on the runtime stage.
  await write('ui/main.tsx', 'export const changed = true\n')
  assert.equal(await sourceDigest(root), first)

  await write('src/main.ts', 'export const changed = true\n')
  const edited = await sourceDigest(root)
  assert.notEqual(edited, first)

  await write(
    'tooling/deployment/images/app.Dockerfile.dockerignore',
    '**/node_modules\nsrc/extra\n',
  )
  const ignoreChanged = await sourceDigest(root)
  assert.notEqual(ignoreChanged, edited)

  await write('src/new.ts', 'export {}\n')
  const added = await sourceDigest(root)
  assert.notEqual(added, ignoreChanged)

  // The guest's context counts for what its Dockerfile copies, and nothing else.
  await write('tooling/deployment/guest/README.md', 'notes\n')
  assert.equal(await sourceDigest(root), added)
  await write('tooling/deployment/guest/package.json', '{}\n')
  assert.notEqual(await sourceDigest(root), added)
})

test('a pattern repeated after a re-inclusion leaves what it re-included sent, as BuildKit does', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-repeat-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'private/kept'), { recursive: true })
  await mkdir(join(root, 'private/other'))
  await writeFile(join(root, 'private/other/f'), 'x\n')
  // BuildKit's output for this context, checked with `docker build --output`: `private` and
  // the empty `private/kept`.
  const ignore = ignoreMatcher('private\n!private/kept\nprivate\n')
  assert.deepEqual(await contextFiles(root, '', ['.'], ignore), ['private', 'private/kept'])
})

test('an ignore file counts only under its exact name', async (t) => {
  const { root } = await repository(t)
  const first = await sourceDigest(root)
  const images = join(root, 'tooling/deployment/images')
  // A case-only rename: BuildKit no longer finds it and falls back to the context root's.
  await rename(
    join(images, 'app.Dockerfile.dockerignore'),
    join(images, 'app.Dockerfile.DOCKERIGNORE'),
  )
  assert.notEqual(await sourceDigest(root), first)
})

test('a COPY source is found only under its exact spelling', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'runner-case-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'license'), 'text\n')
  // On a case-insensitive volume `LICENSE` would open `license`, which BuildKit sends as is.
  assert.deepEqual(await contextFiles(root, '', ['LICENSE'], ignoreMatcher('')), [])
  assert.deepEqual(await contextFiles(root, '', ['license'], ignoreMatcher('')), ['license'])
})

test(
  'an ignore file that is a FIFO is refused before it is read',
  { timeout: 10000 },
  async (t) => {
    const { root } = await repository(t)
    const path = join(root, 'tooling/deployment/images/app.Dockerfile.dockerignore')
    await rm(path)
    await execFileAsync('mkfifo', [path])
    await assert.rejects(sourceDigest(root), { message: 'runner_digest_unsupported_input' })
  },
)

test('a Dockerfile or ignore file that is a link is refused', async (t) => {
  for (const file of ['app.Dockerfile', 'app.Dockerfile.dockerignore']) {
    const { root, write } = await repository(t)
    const path = `tooling/deployment/images/${file}`
    await write('shared/target', await readFile(join(root, path), 'utf8'))
    await rm(join(root, path))
    await symlink('../../../shared/target', join(root, path))
    await assert.rejects(sourceDigest(root), { message: 'runner_digest_unsupported_link' }, file)
  }
})

test('files hard-linked together count as linked, as COPY keeps them', async (t) => {
  const { root, write } = await repository(t)
  await write('src/a.txt', 'same\n')
  await link(join(root, 'src/a.txt'), join(root, 'src/b.txt'))
  const linked = await sourceDigest(root)
  // The same bytes and mode, but no longer one file.
  await rm(join(root, 'src/b.txt'))
  await write('src/b.txt', 'same\n')
  assert.notEqual(await sourceDigest(root), linked)
})

test('a FIFO in a copied directory is counted without being read', async (t) => {
  const { root } = await repository(t)
  const first = await sourceDigest(root)
  await execFileAsync('mkfifo', [join(root, 'src/pipe')])
  assert.notEqual(await sourceDigest(root), first)
})

test('the digest follows what COPY reproduces: links, permission bits and empty directories', async (t) => {
  const { root, write } = await repository(t)
  await write('src/a.txt', 'same\n')
  await write('src/b.txt', 'same\n')
  await symlink('a.txt', join(root, 'src/link'))
  // A link to a directory, or to nothing, is copied as a link.
  await symlink('../ui', join(root, 'src/dir-link'))
  await symlink('missing', join(root, 'src/dangling'))
  const first = await sourceDigest(root)

  await rm(join(root, 'src/link'))
  await symlink('b.txt', join(root, 'src/link'))
  const retargeted = await sourceDigest(root)
  assert.notEqual(retargeted, first, 'a link to equal content elsewhere')

  await chmod(join(root, 'src/a.txt'), 0o755)
  const executable = await sourceDigest(root)
  assert.notEqual(executable, retargeted)
  // A file the runner can't read, without an execute bit either way.
  await chmod(join(root, 'src/b.txt'), 0o600)
  const unreadable = await sourceDigest(root)
  assert.notEqual(unreadable, executable)

  await mkdir(join(root, 'src/empty'))
  const empty = await sourceDigest(root)
  assert.notEqual(empty, unreadable)
  await chmod(join(root, 'src/empty'), 0o700)
  assert.notEqual(await sourceDigest(root), empty)
})

test('BuildKit takes the Dockerfile ignore file, else the context root one, and both are inputs', async (t) => {
  const { root, write } = await repository(t)
  await write('src/local.yaml', 'a\n')
  const specific = 'tooling/deployment/images/app.Dockerfile.dockerignore'
  await rm(join(root, specific))
  const unfiltered = await sourceDigest(root)
  // With no Dockerfile ignore file, the context root's applies.
  await write('.dockerignore', 'src/local.yaml\n')
  const rootIgnore = await sourceDigest(root)
  assert.notEqual(rootIgnore, unfiltered)
  await write('src/local.yaml', 'b\n')
  assert.equal(await sourceDigest(root), rootIgnore, 'excluded by the root ignore file')
  // The Dockerfile's own file takes over from it.
  await write(specific, '\n')
  const specificIgnore = await sourceDigest(root)
  await write('src/local.yaml', 'c\n')
  assert.notEqual(await sourceDigest(root), specificIgnore)
})

test('the app context excludes intake tests at every source depth', async () => {
  const matcher = ignoreMatcher(
    await readFile(join(__dirname, '../deployment/images/app.Dockerfile.dockerignore'), 'utf8'),
  )
  const files = ['x.ts', 'x.test.ts', 'a/x.policy.test.ts', 'a/b/x.functional.serial.test.ts']
  assert.deepEqual(
    files.filter((file) => !matcher.ignored('intake-server/src/' + file)),
    ['x.ts'],
  )
})
