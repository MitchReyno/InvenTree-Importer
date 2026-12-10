const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm, stat, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { claimVmLock, hostRelays, lockPath } = require('../dev/vm-keeper.cjs')

test("relays are found by their VM argument, from any checkout, and other VMs' are not", () => {
  const ps = () => [
    { pid: 10, command: 'node /a/tooling/deployment/bridge/relay.mjs bench-agent-m1 14313 /g img' },
    { pid: 11, command: 'node relay.mjs bench-agent-m1 14313 /g img' },
    { pid: 12, command: 'node /b/relay.mjs bench-agent-m1-other 14313 /g img' },
    { pid: 13, command: 'vim relay.mjs.bak bench-agent-m1' },
    { pid: 14, command: 'node /a/tooling/dev.cjs' },
  ]
  assert.deepEqual(hostRelays('bench-agent-m1', { ps }), [10, 11])
})

async function limaHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'lima-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return { LIMA_HOME: home }
}

test('a VM lock held by a live process refuses a second claim, and its release frees it', async (t) => {
  const env = await limaHome(t)
  const startedAt = () => 'Thu Dec 10 10:00:00 2026'
  const release = claimVmLock('bench-agent-a', { env, startedAt })
  assert.throws(() => claimVmLock('bench-agent-a', { env, startedAt }), {
    code: 'vm_refresh_lock_held',
  })
  // Another VM's lock is separate.
  claimVmLock('bench-agent-b', { env, startedAt })()
  release()
  await assert.rejects(stat(lockPath('bench-agent-a', env)))
  claimVmLock('bench-agent-a', { env, startedAt })()
})

test('a VM lock left by a dead process, or by one whose pid was reused, is taken over', async (t) => {
  const env = await limaHome(t)
  const path = lockPath('bench-agent-a', env)
  await writeFile(path, JSON.stringify({ pid: process.pid, started_at: 'earlier' })).catch(
    async () => {
      const { mkdir } = require('node:fs/promises')
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, JSON.stringify({ pid: process.pid, started_at: 'earlier' }))
    },
  )
  const release = claimVmLock('bench-agent-a', { env, startedAt: () => 'now' })
  assert.equal(JSON.parse(await readFile(path, 'utf8')).started_at, 'now')
  release()
  await writeFile(path, JSON.stringify({ pid: 999999, started_at: 'whenever' }))
  claimVmLock('bench-agent-a', { env, startedAt: (pid) => (pid === 999999 ? undefined : 'now') })()
})
