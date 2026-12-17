import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PACKAGE_ROOT } from '#test/support/paths.ts'

describe('build-guest', () => {
  const SCRIPT = join(PACKAGE_ROOT, 'scripts/build-guest.cjs')
  const BUILD_MS = 60_000

  function workspace(t: TestHooks) {
    const root = mkdtempSync(join(tmpdir(), 'build-guest-'))
    testCleanup(t).after(() => rmSync(root, { recursive: true, force: true }))
    return root
  }

  function build(...args: string[]) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: BUILD_MS })
  }

  test('a named entry is bundled with its TypeScript imports and runs without type stripping', (t) => {
    const root = workspace(t)
    writeFileSync(join(root, 'frames.ts'), 'export const frame: string = "bundled"\n')
    writeFileSync(
      join(root, 'fixture.mjs'),
      'import { frame } from "./frames.ts"\nconsole.log(frame)\n',
    )
    const outdir = join(root, 'out')
    const result = build(
      '--entry',
      join(root, 'fixture.mjs'),
      '--name',
      'tool-worker',
      '--outdir',
      outdir,
    )
    assert.strictEqual(result.status, 0, result.stderr)
    assert.ok(existsSync(join(outdir, 'tool-worker.mjs.map')))
    assert.ok(existsSync(join(outdir, 'metafile.json')))
    assert.match(
      readFileSync(join(outdir, 'tool-worker.mjs'), 'utf8'),
      /sourceMappingURL=tool-worker\.mjs\.map/,
    )
    const ran = spawnSync(
      process.execPath,
      ['--no-experimental-strip-types', join(outdir, 'tool-worker.mjs')],
      {
        encoding: 'utf8',
      },
    )
    assert.strictEqual(ran.stdout, 'bundled\n', ran.stderr)
  })

  test('a package that does not resolve from the output directory fails the build', (t) => {
    const root = workspace(t)
    writeFileSync(join(root, 'entry.ts'), 'import "not-a-real-package-for-guest-build"\n')
    const result = build(
      '--entry',
      join(root, 'entry.ts'),
      '--name',
      'entry',
      '--outdir',
      join(root, 'out'),
    )
    assert.strictEqual(result.status, 1)
    assert.match(result.stderr, /not-a-real-package-for-guest-build does not resolve from /)
  })

  test('a package subpath only esbuild resolves fails the build', (t) => {
    const root = workspace(t)
    writeFileSync(join(root, 'entry.mjs'), 'import "ajv/dist/2020"\n')
    // Inside the package, so ajv itself resolves and only the missing extension can fail.
    const outdir = join(PACKAGE_ROOT, 'dist', `build-guest-test-${process.pid}`)
    testCleanup(t).after(() => rmSync(outdir, { recursive: true, force: true }))
    const result = build('--entry', join(root, 'entry.mjs'), '--name', 'entry', '--outdir', outdir)
    assert.strictEqual(result.status, 1)
    assert.match(result.stderr, /guest_bundle_external_unresolved:\najv\/dist\/2020/)
  })

  test('a package or built-in an ESM bundle would require fails the build', (t) => {
    const root = workspace(t)
    writeFileSync(
      join(root, 'entry.ts'),
      'const ajv = require("ajv")\nconst fs = require("node:fs")\nconsole.log(typeof ajv, typeof fs)\n',
    )
    const outdir = join(PACKAGE_ROOT, 'dist', `build-guest-require-${process.pid}`)
    testCleanup(t).after(() => rmSync(outdir, { recursive: true, force: true }))
    const result = build('--entry', join(root, 'entry.ts'), '--name', 'entry', '--outdir', outdir)
    assert.strictEqual(result.status, 1)
    assert.match(result.stderr, /entry\.mjs requires ajv/)
    assert.match(result.stderr, /entry\.mjs requires node:fs/)
  })

  test('a computed require fails the build', (t) => {
    const root = workspace(t)
    writeFileSync(
      join(root, 'entry.ts'),
      'const name = process.argv[2] ?? "ajv"\nconsole.log(typeof require(name))\n',
    )
    const outdir = join(PACKAGE_ROOT, 'dist', `build-guest-shim-${process.pid}`)
    testCleanup(t).after(() => rmSync(outdir, { recursive: true, force: true }))
    const result = build('--entry', join(root, 'entry.ts'), '--name', 'entry', '--outdir', outdir)
    assert.strictEqual(result.status, 1)
    assert.match(result.stderr, /guest_bundle_require_shim:\n.*entry\.mjs/)
  })

  test('a package that exports TypeScript under a bare name fails the build', (t) => {
    const root = workspace(t)
    writeFileSync(join(root, 'entry.mjs'), 'import "ts-only-package"\n')
    const outdir = join(PACKAGE_ROOT, 'dist', `build-guest-ts-export-${process.pid}`)
    testCleanup(t).after(() => rmSync(outdir, { recursive: true, force: true }))
    const pkg = join(outdir, 'node_modules', 'ts-only-package')
    mkdirSync(pkg, { recursive: true })
    writeFileSync(
      join(pkg, 'package.json'),
      JSON.stringify({ name: 'ts-only-package', type: 'module', exports: './index.ts' }),
    )
    writeFileSync(join(pkg, 'index.ts'), 'export const value: string = "typed"\n')
    const result = build('--entry', join(root, 'entry.mjs'), '--name', 'entry', '--outdir', outdir)
    assert.strictEqual(result.status, 1)
    assert.match(result.stderr, /guest_bundle_external_unresolved:\nts-only-package/)
  })

  test('incomplete or unknown options are refused', () => {
    for (const args of [
      ['--entry', 'x.ts'],
      ['--entry', 'x.ts', '--name', 'x', '--outdir'],
      ['--entry', 'x.ts', '--name', 'Bad/Name', '--outdir', 'out'],
      ['--entry', 'x.ts', '--name', 'x', '--outdir', 'out', '--extra', 'y'],
      ['--entry', 'x.ts', '--entry', 'y.ts', '--name', 'x', '--outdir', 'out'],
      ['--outdir', 'out', '--name', 'x'],
      ['--outdir'],
      ['--outdir', '--entry'],
      ['--outdir', '--name'],
    ]) {
      const result = build(...args)
      assert.strictEqual(result.status, 1, args.join(' '))
      assert.match(result.stderr, /^usage: build-guest\.cjs/, args.join(' '))
    }
  })
})
