import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// The guard's coverage table against the running Node: every function export of each watched
// module is listed exactly once, and each one the guard acts on is wrapped. Run in a child, so
// this test process keeps Node's own functions.
const guard = fileURLToPath(new URL('../test-placement/guard.mjs', import.meta.url))

const PROBE = `
// Linux has no lchmod; model it when asked, so both platforms are checked from either.
if (process.env.WITHOUT_LCHMOD) {
  const fs = (await import('node:fs')).default
  fs.lchmod = undefined
  fs.lchmodSync = undefined
  fs.promises.lchmod = undefined
}
const g = await import(${JSON.stringify(guard)})
g.activate(${JSON.stringify(guard)})
g.deactivate()
// The FileHandle prototype is reached through a handle.
const { open } = await import('node:fs/promises')
await (await open(${JSON.stringify(guard)})).close()
const report = {}
for (const [specifier, coverage] of Object.entries(g.COVERAGE)) {
  const module = g.watchedModule(specifier)
  const exported =
    specifier === 'FileHandle'
      ? Object.getOwnPropertyNames(module).filter(
          (name) =>
            name !== 'constructor' &&
            typeof Object.getOwnPropertyDescriptor(module, name).value === 'function',
        )
      : Object.keys(module).filter((name) => typeof module[name] === 'function')
  const platformOnly = coverage.platformOnly ?? []
  const acted = [
    ...(coverage.blocked ?? []),
    ...(coverage.blockedClasses ?? []),
    ...Object.keys(coverage.openFlags ?? {}),
    ...(coverage.descriptorWrite ?? []),
    ...(coverage.fileDatabase ?? []),
  ]
  const listed = [...acted, ...Object.keys(coverage.viaPrototype ?? {}), ...(coverage.readOnly ?? [])]
  report[specifier] = {
    unlisted: exported.filter((name) => !listed.includes(name)).sort(),
    listedTwice: listed.filter((name, index) => listed.indexOf(name) !== index),
    notExported: listed.filter((name) => !exported.includes(name) && !platformOnly.includes(name)),
    unwrapped: acted.filter((name) => exported.includes(name) && !g.isGuardedExport(specifier, name)),
  }
}
console.log(JSON.stringify(report))
`

for (const [platform, env] of [
  ['this platform', {}],
  ['a platform without lchmod (Linux)', { WITHOUT_LCHMOD: '1' }],
]) {
  test(`every function export of a watched module is classified once and guarded as listed, on ${platform}`, () => {
    checkCoverage(env)
  })
}

function checkCoverage(env) {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  assert.equal(run.status, 0, run.stderr)
  const report = JSON.parse(run.stdout)
  assert.ok(Object.keys(report).length >= 9)
  for (const [specifier, result] of Object.entries(report)) {
    assert.deepEqual(
      result,
      { unlisted: [], listedTwice: [], notExported: [], unwrapped: [] },
      `${specifier} on Node ${process.version}`,
    )
  }
}
