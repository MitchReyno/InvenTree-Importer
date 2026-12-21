import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  cpSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const impactAnalysisFiles = readdirSync(join(root, 'tooling/impact-analysis')).map(
  (name) => `tooling/impact-analysis/${name}`,
)

function fixture(t, { impactGate = false, markdownLint = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-format-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  for (const file of [
    'package.json',
    '.prettierrc.json',
    '.prettierignore',
    '.pre-commit-config.yaml',
    '.remarkrc.json',
    'eslint.config.mjs',
    'tooling/eslint/readability.mjs',
    'tooling/eslint/typed-rules.mjs',
    // The data-layer rules read the ownership map when ESLint loads.
    'tooling/eslint/data-layer.mjs',
    'intake-server/table-ownership.json',
    // The clock rules read their lists when ESLint loads.
    'tooling/clock/ast-helpers.cjs',
    'tooling/eslint/clock.mjs',
    'intake-server/clock-rule.json',
    'tooling/test-placement/eslint.mjs',
    'tooling/test-placement/intake-rules.cjs',
    'tooling/test-placement/suites.mjs',
    'tooling/docs/remark-files.cjs',
    'tooling/docs/format-changed-markdown.cjs',
    'tooling/docs/markdown-ci-paths.cjs',
    ...impactAnalysisFiles,
    // The typed rules need each package's TypeScript project.
    'intake-server/tsconfig.json',
    'contracts/tsconfig.json',
    'media-decoder/tsconfig.json',
    'test-kit/tsconfig.json',
  ]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    cpSync(join(root, file), join(cwd, file))
  }
  // Reuse installed tools, never install shared hooks or change the source worktree's index.
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction')
  symlinkSync(join(root, 'backend'), join(cwd, 'backend'), 'junction')
  // `backend` is linked from the real tree. Without UV_NO_SYNC, every `uv run` here reinstalls
  // the project from this fixture's path and points the shared environment's scripts at it.
  const env = { ...process.env, UV_NO_SYNC: '1' }
  delete env.VIRTUAL_ENV
  // The impact-analysis gate has its own tests; here it would block every formatting commit.
  // The Markdown CI hooks need this repository's docs tree, which the fixture does not copy.
  const markdownCiHooks = [
    'openspec-backlog',
    'docs-check',
    ...(markdownLint ? [] : ['lint-markdown']),
  ]
  env.SKIP = (impactGate ? markdownCiHooks : ['impact-analysis', ...markdownCiHooks]).join(',')
  const run = (command, args, status = 0) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 120_000 })
    assert.equal(result.error, undefined)
    assert.equal(
      result.status,
      status,
      `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`,
    )
    return result.stdout + result.stderr
  }
  const write = (file, value) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), value)
  }
  const read = (file) => readFileSync(join(cwd, file), 'utf8')
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '--quiet')
  git('config', 'user.name', 'Formatting test')
  git('config', 'user.email', 'formatting-test@example.invalid')
  appendFileSync(join(cwd, git('rev-parse', '--git-path', 'info/exclude').trim()), '\n/.amp/in/\n')
  // No commit is needed: an unborn isolated index is sufficient for pre-commit.
  const hook = (id, status = 0) =>
    run('uv', ['run', '--project', 'backend', 'pre-commit', 'run', id], status)
  return { cwd, run, write, read, git, hook }
}

test('frontend styled templates format without changing generator template bytes', (t) => {
  const { run, write, read } = fixture(t)
  const template = 'color:red;padding:0  2px;'
  write(
    'frontend/src/Probe.tsx',
    "import styled from 'styled-components'\nexport const Probe = styled.div`" + template + '`\n',
  )
  write(
    'contracts/scripts/probe.cjs',
    'const style = css`' + template + '`\nmodule.exports = style\n',
  )
  run('pnpm', ['format'])
  assert.match(read('frontend/src/Probe.tsx'), /color: red;\n\s+padding: 0 2px;/)
  assert.ok(read('contracts/scripts/probe.cjs').includes('`' + template + '`'))
  const formatted = read('frontend/src/Probe.tsx')
  run('pnpm', ['format:check'])
  run('pnpm', ['format'])
  assert.equal(read('frontend/src/Probe.tsx'), formatted)
})

test('code CLI formats supported languages, is idempotent, and preserves excluded bytes', (t) => {
  const { run, write, read } = fixture(t)
  const code = {
    'probe.js': 'export const value={message:"hello"};\n',
    'probe.jsx': 'export const View=()=> <div>Hello</div>;\n',
    'probe.ts': 'export const value:number=1;\n',
    'probe.tsx': 'export const View=()=> <div className="test">Hello</div>;\n',
    'probe.cjs': 'module.exports={message:"hello"};\n',
    'probe.mjs': 'export const value={message:"hello"};\n',
    'probe.cts': 'export const value:number=1;\n',
    'probe.mts': 'export const value:number=1;\n',
    'probe.css': '.test{color:red;padding:0 1px}\n',
    'probe.json': '{"message":"hello"}\n',
    'probe.jsonc': '// Keep comments\n{"message":"hello"}\n',
  }
  const preserved = {
    'contracts/generated/probe.ts': 'export const generated={value:1};\n',
    'contracts/vectors/probe.json': '{"exact":true}\n',
    'intake-server/tests/fixtures/probe.json': '{"exact":true}\n',
    'docs/example/original.html': '<div>  original </div>\n',
    'docs/example/original.json': '{"exact":true}\n',
    'intake-server/migrations/0001_foundation.sql': '-- immutable\nSELECT  1;\n',
    '.claude/worktrees/probe/probe.ts': 'export const local={value:1};\n',
    '.amp/in/artifacts/probe.json': '{"exact":true}\n',
    'probe.md': `# Heading\n\n${'Unwrapped prose. '.repeat(30).trim()}\n`,
    'probe.py': 'value={"hello":1}\n',
    'probe.yaml': 'key:  value\n',
  }
  for (const [file, value] of Object.entries({ ...code, ...preserved })) write(file, value)
  run('pnpm', ['format:check'], 1)
  run('pnpm', ['format'])
  const formatted = Object.fromEntries(Object.keys(code).map((file) => [file, read(file)]))
  for (const file of Object.keys(code)) assert.notEqual(formatted[file], code[file], file)
  run('pnpm', ['format:check'])
  run('pnpm', ['format'])
  // Explicit CLI paths (as passed by hooks/editors) must not bypass the ignore policy.
  run('pnpm', ['exec', 'prettier', '--write', ...Object.keys(preserved)])
  for (const [file, value] of Object.entries(formatted)) assert.equal(read(file), value, file)
  for (const [file, value] of Object.entries(preserved)) assert.equal(read(file), value, file)
  write('invalid.ts', 'export const broken = {\n')
  run('pnpm', ['format:check'], 2)
})

test('real hooks report rewrites without staging them, then pass after explicit staging', (t) => {
  const { run, write, read, git } = fixture(t)
  const before = {
    'probe.tsx': 'export const View=()=> <div>Hello</div>;\n',
    'probe.cjs': 'module.exports={message:"hello"};\n',
    'probe.css': '.test{color:red}\n',
    'probe.json': '{"message":"hello"}\n',
    'probe.py': 'value={"hello":1}\n',
    'probe.md': `# Heading\n\n${'Unwrapped prose. '.repeat(30).trim()}\n`,
    'contracts/generated/probe.json': '{"exact":true}\n',
    'intake-server/tests/fixtures/original.py': 'value={"exact":True}\n',
    'wrapped.md':
      '# Steps\n\nRead the [guide](probe.md)\nbefore continuing.\\\nNext line.\n\n- [ ] Prepare\n  - [ ] Check `code`\n    and continue.\n\n```text\nunchanged\n```\n',
  }
  for (const [file, value] of Object.entries(before)) write(file, value)
  git('add', '--', ...Object.keys(before))
  // This is a disposable standalone repository, not any shared Git worktree.
  assert.equal(git('rev-parse', '--git-common-dir').trim(), '.git')
  run('pnpm', ['hooks:install'])
  run('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'test: formatting hook'], 1)
  for (const file of ['probe.tsx', 'probe.cjs', 'probe.css', 'probe.json', 'probe.py']) {
    assert.notEqual(read(file), before[file], file)
    assert.equal(git('show', `:${file}`), before[file], `must not stage ${file}`)
  }
  assert.equal(read('wrapped.md'), before['wrapped.md'])
  assert.equal(read('probe.md'), before['probe.md'], 'remark must not hard-wrap prose')
  assert.equal(read('contracts/generated/probe.json'), before['contracts/generated/probe.json'])
  assert.equal(
    read('intake-server/tests/fixtures/original.py'),
    before['intake-server/tests/fixtures/original.py'],
  )
  git('add', '--', ...Object.keys(before))
  run('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'test: formatting hook'])
  assert.equal(git('show', 'HEAD:wrapped.md'), before['wrapped.md'])
  run('pnpm', ['format:python:check', 'probe.py'])
  const python = read('probe.py')
  run('pnpm', ['format:python', 'probe.py'])
  assert.equal(read('probe.py'), python)
})

test('the impact-analysis hook blocks an unacknowledged commit until the pass is recorded', (t) => {
  const { run, write, git } = fixture(t, { impactGate: true })
  write('docs/notes.md', '# Notes\n')
  write('probe.cjs', "module.exports = { message: 'hello' }\n")
  git('add', '--', 'docs/notes.md', 'probe.cjs')
  run('pnpm', ['hooks:install'])
  const commit = ['-c', 'commit.gpgsign=false', 'commit', '-m', 'test: impact gate']
  const refused = run('git', commit, 1)
  assert.match(refused, /impact-analysis: this commit needs an impact analysis pass/)
  assert.match(refused, /A probe\.cjs/)
  assert.match(refused, /A docs\/notes\.md/)
  assert.match(refused, /pnpm impact report/)
  run('node', ['tooling/impact-analysis/cli.cjs', 'report'])
  const summary = 'Checked probe.cjs: new module, nothing imports it yet; no tests needed.'
  const adversarial =
    'Tried an empty export and a note beside the module; the gate still listed both.'
  run('node', [
    'tooling/impact-analysis/cli.cjs',
    'ack',
    '--summary',
    summary,
    '--adversarial',
    adversarial,
  ])
  run('git', commit)
  // `git commit -a` commits a temporary index; the hook must judge those bytes, not the old ones.
  write('probe.cjs', "module.exports = { message: 'changed' }\n")
  const all = ['-c', 'commit.gpgsign=false', 'commit', '-a', '-m', 'test: impact gate, all']
  assert.match(run('git', all, 1), /probe\.cjs: changed since it was acknowledged/)
  git('add', 'probe.cjs')
  run('node', ['tooling/impact-analysis/cli.cjs', 'report'])
  run('node', [
    'tooling/impact-analysis/cli.cjs',
    'ack',
    '--summary',
    summary,
    '--adversarial',
    adversarial,
  ])
  run('git', all)
})

test('partial staging is preserved and malformed code fails the actual hook', (t) => {
  const { write, read, git, hook } = fixture(t)
  const staged = 'module.exports = { message: "staged" };\n'
  const unstaged = '// Unstaged work stays outside the index.\n'
  write('probe.cjs', staged)
  git('add', 'probe.cjs')
  write('probe.cjs', staged + unstaged)
  hook('prettier', 1)
  assert.equal(git('show', ':probe.cjs'), staged)
  assert.ok(read('probe.cjs').includes(unstaged))
  // pre-commit may roll back fixes when the unstaged patch conflicts; either way no work is lost.
  write('probe.cjs', "module.exports = { message: 'staged' }\n")
  git('add', 'probe.cjs')
  write('probe.cjs', read('probe.cjs') + unstaged)
  hook('prettier')
  assert.equal(git('show', ':probe.cjs'), "module.exports = { message: 'staged' }\n")
  assert.ok(read('probe.cjs').endsWith(unstaged))
  write('broken.tsx', 'export const View = () => <div>\n')
  git('add', 'broken.tsx')
  hook('prettier', 1)
})

test('large added files are rejected', (t) => {
  const { write, git, hook } = fixture(t)
  const allowed = 'docs/example/allowed.bin'
  const large = 'docs/example/large.bin'
  write(allowed, 'x'.repeat(512_000))
  git('add', '--', allowed)
  hook('check-added-large-files')
  write(large, 'x'.repeat(512_001))
  git('add', '--', large)
  const output = hook('check-added-large-files', 1)
  assert.ok(output.includes(large), 'large added files must be rejected')
})

test('shared readability hook rejects missing separation without rewriting or staging source', (t) => {
  const { run, write, read, git, hook } = fixture(t)
  const source = 'frontend/src/probe.ts'
  const condensed = 'export function first() {}\nexport function second() {}\n'
  write(source, condensed)
  write('intake-server/src/probe.ts', 'export const value = 1\n')
  write('contracts/src/probe.ts', 'export const value = 1\n')
  write('media-decoder/src/probe.ts', 'export const value = 1\n')
  write('test-kit/src/probe.ts', 'export const value = 1\n')
  const preserved = 'export const exactProtocol = {\n'
  write('intake-server/src/fixtures/protocol.ts', preserved)
  write('contracts/src/generated/protocol.ts', preserved)
  git('add', source)
  const output = hook('eslint-readability', 1)
  assert.ok(output.includes('padding-line-between-statements'), output)
  assert.equal(read(source), condensed)
  assert.equal(git('show', ':' + source), condensed)
  run('pnpm', ['format:readability'])
  run('pnpm', ['format'])
  assert.equal(read(source), 'export function first() {}\n\nexport function second() {}\n')
  assert.equal(git('show', ':' + source), condensed, 'formatter must not stage its changes')
  git('add', source)
  hook('eslint-readability')
  assert.equal(read('intake-server/src/fixtures/protocol.ts'), preserved)
  assert.equal(read('contracts/src/generated/protocol.ts'), preserved)
})

test('pre-commit runs the Lint / Markdown CI checks before impact analysis', () => {
  const config = readFileSync(join(root, '.pre-commit-config.yaml'), 'utf8')
  const hooks = [...config.matchAll(/^\s+- id: (\S+)/gm)].map((match) => match[1])
  assert.deepEqual(hooks.slice(-4), [
    'openspec-backlog',
    'docs-check',
    'lint-markdown',
    'impact-analysis',
  ])
  assert.match(config, /entry: node tooling\/openspec\/backlog\.cjs --validate-only --staged\n/)
  assert.match(config, /entry: pnpm docs:check --staged\n/)
  assert.match(config, /entry: node tooling\/docs\/lint-tracked-markdown\.cjs\n/)
})

test('the markdown lint hook rejects a bare URL and leaves valid Markdown alone', (t) => {
  const { cwd, write, read, git, hook } = fixture(t, { markdownLint: true })
  // The fixture links the real backend tree, including `.venv`; honour the repository ignores.
  cpSync(join(root, '.gitignore'), join(cwd, '.gitignore'))
  mkdirSync(join(cwd, 'tooling/docs'), { recursive: true })
  mkdirSync(join(cwd, 'tooling/impact-analysis'), { recursive: true })
  cpSync(
    join(root, 'tooling/docs/lint-tracked-markdown.cjs'),
    join(cwd, 'tooling/docs/lint-tracked-markdown.cjs'),
  )
  cpSync(
    join(root, 'tooling/docs/markdown-ci-paths.cjs'),
    join(cwd, 'tooling/docs/markdown-ci-paths.cjs'),
  )
  cpSync(
    join(root, 'tooling/impact-analysis/git.cjs'),
    join(cwd, 'tooling/impact-analysis/git.cjs'),
  )
  write('ok.md', '# Title\n\nA sentence.\n')
  git('add', '--', '.gitignore', 'ok.md')
  hook('lint-markdown')
  write('scratch.md', '# Title\n\nSee https://example.com\n')
  hook('lint-markdown')
  write('bad.md', '# Title\n\nSee https://example.com\n')
  git('add', 'bad.md')
  const output = hook('lint-markdown', 1)
  assert.match(output, /bad\.md/)
  git('rm', '-f', 'bad.md')
  write('note.mdown', '# Title\n\nSee https://example.com\n')
  git('add', 'note.mdown')
  const mdown = hook('lint-markdown', 1)
  assert.match(mdown, /note\.mdown/)
  git('rm', '-f', 'note.mdown')
  write('docs/d.md', '# Title\n\nA sentence.\n')
  write('docs/[draft].md', '# Title\n\nSee https://example.com\n')
  git('add', '--', 'docs/d.md', 'docs/[draft].md')
  const globbed = hook('lint-markdown', 1)
  assert.match(globbed, /\[draft\]\.md/)
  git('rm', '-f', '--', 'docs/d.md', 'docs/[draft].md')
  write('docs/draft.md', '# Title\n\nA sentence.\n')
  write('docs/@(draft).md', '# Title\n\nSee https://example.com\n')
  git('add', '--', 'docs/draft.md', 'docs/@(draft).md')
  const extglob = hook('lint-markdown', 1)
  assert.match(extglob, /@\(draft\)\.md/)
  git('rm', '-f', '--', 'docs/draft.md', 'docs/@(draft).md')
  write('ok.md', '# Title\n\nA sentence.\n')
  write('note.mdwn', '# Title\n\nSee https://example.com\n')
  git('add', '--', 'ok.md', 'note.mdwn')
  const mdwn = hook('lint-markdown', 1)
  assert.match(mdwn, /note\.mdwn/)
  git('rm', '-f', 'note.mdwn')
  write('ignored.md', '# Title\n\nSee https://example.com\n')
  git('add', '-f', 'ignored.md')
  write('.gitignore', read('.gitignore') + '\nignored.md\n')
  git('add', '.gitignore')
  hook('lint-markdown')
  hook('remark')
  assert.equal(read('ignored.md'), '# Title\n\nSee https://example.com\n')
})

test('glob Markdown is formatted in place and local excludes do not hide lint failures', (t) => {
  const { cwd, write, read, git, hook } = fixture(t, { markdownLint: true })
  cpSync(join(root, '.gitignore'), join(cwd, '.gitignore'))
  mkdirSync(join(cwd, 'tooling/docs'), { recursive: true })
  mkdirSync(join(cwd, 'tooling/impact-analysis'), { recursive: true })
  cpSync(
    join(root, 'tooling/docs/lint-tracked-markdown.cjs'),
    join(cwd, 'tooling/docs/lint-tracked-markdown.cjs'),
  )
  cpSync(
    join(root, 'tooling/docs/markdown-ci-paths.cjs'),
    join(cwd, 'tooling/docs/markdown-ci-paths.cjs'),
  )
  cpSync(
    join(root, 'tooling/impact-analysis/git.cjs'),
    join(cwd, 'tooling/impact-analysis/git.cjs'),
  )
  write('.gitignore', read('.gitignore'))
  write('docs/d.md', '# Title\n\nA sentence.\n')
  write('docs/[draft].md', '# Title\n\nA sentence.\n')
  git('add', '--', '.gitignore', 'docs/d.md', 'docs/[draft].md')
  write('docs/[draft].md', '# Title\n\nA sentence.\n\n')
  git('add', '--', 'docs/[draft].md')
  hook('remark', 1)
  assert.equal(read('docs/d.md'), '# Title\n\nA sentence.\n')
  write('docs/[draft].md', '# Title\n\nSee https://example.com\n')
  git('add', '--', 'docs/[draft].md')
  appendFileSync(join(cwd, git('rev-parse', '--git-path', 'info/exclude').trim()), '\n*draft*\n')
  const excluded = hook('lint-markdown', 1)
  assert.match(excluded, /\[draft\]\.md/)
})

test('a workflow change still lints tracked Markdown that CI would select', (t) => {
  const { cwd, write, git, hook } = fixture(t, { markdownLint: true })
  cpSync(join(root, '.gitignore'), join(cwd, '.gitignore'))
  mkdirSync(join(cwd, 'tooling/docs'), { recursive: true })
  mkdirSync(join(cwd, 'tooling/impact-analysis'), { recursive: true })
  mkdirSync(join(cwd, '.github/workflows'), { recursive: true })
  cpSync(
    join(root, 'tooling/docs/lint-tracked-markdown.cjs'),
    join(cwd, 'tooling/docs/lint-tracked-markdown.cjs'),
  )
  cpSync(
    join(root, 'tooling/docs/markdown-ci-paths.cjs'),
    join(cwd, 'tooling/docs/markdown-ci-paths.cjs'),
  )
  cpSync(
    join(root, 'tooling/impact-analysis/git.cjs'),
    join(cwd, 'tooling/impact-analysis/git.cjs'),
  )
  write('ok.md', '# Title\n\nA sentence.\n')
  write('note.mdwn', '# Title\n\nSee https://example.com\n')
  git('add', '--', '.gitignore', 'ok.md', 'note.mdwn')
  git('commit', '-qm', 'markdown')
  write('.github/workflows/lint.yml', 'name: Lint\n')
  git('add', '.github/workflows/lint.yml')
  const output = hook('lint-markdown', 1)
  assert.match(output, /note\.mdwn/)
})
