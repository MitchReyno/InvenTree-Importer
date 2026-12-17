import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PACKAGE_ROOT } from '#test/support/paths.ts'

describe('guest-bundle-imports', () => {
  const SCRIPT = join(PACKAGE_ROOT, 'scripts/build-guest.cjs')
  const BUILD_MS = 120_000
  // The database driver and ORM, subpaths included.
  const DATABASE_PACKAGE = /^(pg|drizzle-orm)(\/|$)/
  const DATABASE_SOURCE = /(^|\/)src\/db\//

  interface Metafile {
    inputs: Record<string, unknown>
    outputs: Record<
      string,
      { imports?: { path: string; external?: boolean }[]; inputs: Record<string, unknown> }
    >
  }

  /** Runs the guest build with `args` (none: every entry the image ships) and returns its metafile. */
  function build(outdir: string, ...args: string[]): Metafile {
    const result = spawnSync(process.execPath, [SCRIPT, ...args, '--outdir', outdir], {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      timeout: BUILD_MS,
    })
    assert.strictEqual(result.status, 0, result.stderr)
    return JSON.parse(readFileSync(join(outdir, 'metafile.json'), 'utf8')) as Metafile
  }

  /**
   * Each bundle's emitted database package imports, and the database sources the build resolved.
   * Sources come from the whole build, so one that tree-shaking drops from a bundle still counts.
   */
  function databaseImports(metafile: Metafile) {
    const packages: Record<string, string[]> = {}
    for (const [output, bundle] of Object.entries(metafile.outputs)) {
      if (!output.endsWith('.mjs')) {
        continue
      }
      const found = new Set<string>()
      for (const imported of bundle.imports ?? []) {
        if (imported.external && DATABASE_PACKAGE.test(imported.path)) {
          found.add(imported.path)
        }
      }
      packages[output.slice(output.lastIndexOf('/') + 1)] = [...found].sort()
    }
    const sources = Object.keys(metafile.inputs)
      .filter((input) => DATABASE_SOURCE.test(input))
      .sort()
    return { packages, sources }
  }

  function buildOutdir(t: TestHooks, name: string) {
    // Under the package, so the build's resolution check finds its dependencies.
    const outdir = join(PACKAGE_ROOT, 'dist', `guest-imports-${process.pid}-${name}`)
    testCleanup(t).after(() => rmSync(outdir, { recursive: true, force: true }))
    return outdir
  }

  test('no guest bundle loads database code', (t) => {
    const found = databaseImports(build(buildOutdir(t, 'shipped')))
    const bundles = Object.keys(found.packages)
    assert.ok(bundles.length > 0, 'the build produced no bundle')
    for (const bundle of bundles) {
      assert.deepEqual(found.packages[bundle], [], bundle)
    }
    assert.deepEqual(found.sources, [])
  })

  test('the guard sees a database source that tree-shaking drops from the bundle', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'guest-imports-'))
    testCleanup(t).after(() => rmSync(root, { recursive: true, force: true }))
    const entry = join(root, 'entry.mjs')
    const unused = join(PACKAGE_ROOT, 'src/db/storable-text.ts')
    writeFileSync(
      entry,
      `import { storableText } from ${JSON.stringify(unused)}\nconsole.log('guest')\n`,
    )
    const metafile = build(buildOutdir(t, 'control'), '--entry', entry, '--name', 'control')
    const [bundle] = Object.entries(metafile.outputs).filter(([output]) => output.endsWith('.mjs'))
    assert.strictEqual(
      Object.hasOwn(bundle[1].inputs, 'src/db/storable-text.ts'),
      false,
      'the fixture must leave the database source out of the bundle',
    )
    assert.deepEqual(databaseImports(metafile).sources, ['src/db/storable-text.ts'])
  })
})
