import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// The guard's coverage table against the running Node: every function export of each watched
// module is listed exactly once, and each one the guard acts on is wrapped. Run in a child, so
// this test process keeps Node's own functions.
const guard = fileURLToPath(new URL('../test-placement/guard.mjs', import.meta.url))

const PROBE = `
const g = await import(${JSON.stringify(guard)})
g.activate(${JSON.stringify(guard)})
g.deactivate()
const report = {}
for (const [specifier, coverage] of Object.entries(g.COVERAGE)) {
  const module = g.watchedModule(specifier)
  const exported = Object.keys(module).filter((name) => typeof module[name] === 'function')
  const acted = [
    ...(coverage.blocked ?? []),
    ...(coverage.blockedClasses ?? []),
    ...Object.keys(coverage.openFlags ?? {}),
    ...(coverage.descriptorWrite ?? []),
  ]
  const listed = [...acted, ...Object.keys(coverage.viaPrototype ?? {}), ...(coverage.readOnly ?? [])]
  report[specifier] = {
    unlisted: exported.filter((name) => !listed.includes(name)).sort(),
    listedTwice: listed.filter((name, index) => listed.indexOf(name) !== index),
    notExported: listed.filter((name) => !exported.includes(name)),
    unwrapped: acted.filter((name) => !g.isGuardedExport(specifier, name)),
  }
}
console.log(JSON.stringify(report))
`

test('every function export of a watched module is classified once and guarded as listed', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], {
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  const report = JSON.parse(run.stdout)
  assert.ok(Object.keys(report).length >= 7)
  for (const [specifier, result] of Object.entries(report)) {
    assert.deepEqual(
      result,
      { unlisted: [], listedTwice: [], notExported: [], unwrapped: [] },
      `${specifier} on Node ${process.version}`,
    )
  }
})
