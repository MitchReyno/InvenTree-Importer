import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const SCRIPT = join(PACKAGE_ROOT, 'scripts/build-guest.cjs')
const BUILD_MS = 120_000
const GUEST_ENTRIES = ['guest-main', 'tool-worker', 'credential-main', 'catalog-main']
// The database driver and ORM, subpaths included.
const DATABASE_PACKAGE = /^(pg|drizzle-orm)(\/|$)/
const DATABASE_SOURCE = /(^|\/)src\/db\//

interface Metafile {
  inputs: Record<string, unknown>
  outputs: Record<string, { imports?: { path: string; external?: boolean }[] }>
}

/** Builds one guest entry as the image does, and returns its metafile. */
function buildEntry(name: string, outdir: string): Metafile {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--entry', `src/agents/shared-vm/${name}.ts`, '--name', name, '--outdir', outdir],
    { cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: BUILD_MS },
  )
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(readFileSync(join(outdir, 'metafile.json'), 'utf8')) as Metafile
}

/** The database packages the bundle still imports, and the database sources it was built from. */
function databaseImports(metafile: Metafile) {
  const packages = new Set<string>()
  for (const output of Object.values(metafile.outputs)) {
    for (const imported of output.imports ?? []) {
      if (imported.external && DATABASE_PACKAGE.test(imported.path)) {
        packages.add(imported.path)
      }
    }
  }
  const sources = Object.keys(metafile.inputs).filter((input) => DATABASE_SOURCE.test(input))
  return { packages: [...packages].sort(), sources: sources.sort() }
}

for (const name of GUEST_ENTRIES) {
  test(`the ${name} bundle loads no database code`, (t) => {
    // Under the package, so the build's resolution check finds its dependencies.
    const outdir = join(PACKAGE_ROOT, 'dist', `guest-imports-${process.pid}-${name}`)
    t.after(() => rmSync(outdir, { recursive: true, force: true }))
    const found = databaseImports(buildEntry(name, outdir))
    assert.deepEqual(found, { packages: [], sources: [] })
  })
}
