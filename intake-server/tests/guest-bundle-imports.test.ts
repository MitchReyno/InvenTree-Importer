import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const SCRIPT = join(PACKAGE_ROOT, 'scripts/build-guest.cjs')
const BUILD_MS = 120_000
// The database driver and ORM, subpaths included.
const DATABASE_PACKAGE = /^(pg|drizzle-orm)(\/|$)/
const DATABASE_SOURCE = /(^|\/)src\/db\//

interface Metafile {
  outputs: Record<
    string,
    { imports?: { path: string; external?: boolean }[]; inputs: Record<string, unknown> }
  >
}

/** Builds every guest entry the image ships, as its build stage does, and returns the metafile. */
function buildGuest(outdir: string): Metafile {
  const result = spawnSync(process.execPath, [SCRIPT, '--outdir', outdir], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    timeout: BUILD_MS,
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(readFileSync(join(outdir, 'metafile.json'), 'utf8')) as Metafile
}

/** Each bundle's database package imports and the database sources it was built from. */
function databaseImports(metafile: Metafile) {
  const found: Record<string, { packages: string[]; sources: string[] }> = {}
  for (const [output, bundle] of Object.entries(metafile.outputs)) {
    if (!output.endsWith('.mjs')) {
      continue
    }
    const packages = new Set<string>()
    for (const imported of bundle.imports ?? []) {
      if (imported.external && DATABASE_PACKAGE.test(imported.path)) {
        packages.add(imported.path)
      }
    }
    const sources = Object.keys(bundle.inputs).filter((input) => DATABASE_SOURCE.test(input))
    found[output.slice(output.lastIndexOf('/') + 1)] = {
      packages: [...packages].sort(),
      sources: sources.sort(),
    }
  }
  return found
}

test('no guest bundle loads database code', (t) => {
  // Under the package, so the build's resolution check finds its dependencies.
  const outdir = join(PACKAGE_ROOT, 'dist', `guest-imports-${process.pid}`)
  t.after(() => rmSync(outdir, { recursive: true, force: true }))
  const found = databaseImports(buildGuest(outdir))
  assert.ok(Object.keys(found).length > 0, 'the build produced no bundle')
  for (const [bundle, imports] of Object.entries(found)) {
    assert.deepEqual(imports, { packages: [], sources: [] }, bundle)
  }
})
