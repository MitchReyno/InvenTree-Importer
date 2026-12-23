import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessingInputV6Dto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { MAX_PROTECTED_HOSTS } from '#/agents/shared-vm/protected-hosts.ts'
import { MAX_TURN_POLICY_BYTES, turnPolicy, writeTurnPolicy } from './turn-policy.ts'

describe('turn-policy', () => {
  function manifest(
    web = { public_pages: false, prefer_datasheets: false },
    profileId = 'shared-vm-agent/4',
  ) {
    const agent = { provider: 'claude', authentication: 'subscription' }
    return { profile_id: profileId, web, agent } as ProcessingInputV6Dto
  }

  test('only shared-vm-agent/4 opens public pages, and only when its sealed setting says so', () => {
    const hosts = ['inventory.example.com', '203.0.113.10']
    assert.deepEqual(
      turnPolicy(manifest({ public_pages: true, prefer_datasheets: false }), hosts),
      {
        version: 2,
        route: 'claude',
        public_pages: true,
        protected_hosts: hosts,
      },
    )
    // Sealed off: closed, whatever the datasheet preference.
    assert.strictEqual(
      turnPolicy(manifest({ public_pages: false, prefer_datasheets: true }), hosts).public_pages,
      false,
    )
    assert.strictEqual(turnPolicy(manifest(), hosts).public_pages, false)
    // No other profile opens them, whatever it carries.
    for (const profileId of ['shared-vm-agent/1', 'shared-vm-agent/3', 'shared-vm-agent/2']) {
      const other = manifest({ public_pages: true, prefer_datasheets: true }, profileId)
      assert.strictEqual(turnPolicy(other, hosts).public_pages, false, profileId)
    }
  })

  test('the largest valid policy fits the size the egress proxy reads', () => {
    const hosts = Array.from({ length: MAX_PROTECTED_HOSTS }, (_value, index) =>
      [
        `${String(index).padStart(2, '0')}${'a'.repeat(61)}`,
        'a'.repeat(63),
        'a'.repeat(63),
        'b'.repeat(61),
      ].join('.'),
    )
    assert.ok(hosts.every((host) => host.length === 253))
    const policy = turnPolicy(manifest(), hosts)
    assert.ok(Buffer.byteLength(JSON.stringify(policy)) <= MAX_TURN_POLICY_BYTES)
  })

  test('a command whose protected hosts are missing or malformed is refused', () => {
    for (const value of [
      undefined,
      'inventory.example.com',
      ['Inventory.Example.com'],
      ['inventree'],
      ['2606:4700::1111%eth0'],
      [42],
      Array.from({ length: 33 }, (_value, index) => `h${index}.example.com`),
    ]) {
      assert.throws(() => turnPolicy(manifest(), value), /invalid_turn/, JSON.stringify(value))
    }
  })

  test('a manifest with no provider has no policy', () => {
    const { agent: _agent, ...unselected } = manifest()
    assert.throws(() => turnPolicy(unselected as ProcessingInputV6Dto, []), /invalid_turn/)
  })

  test('the policy file is replaced atomically and leaves no temporary file', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'turn-policy-'))
    testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
    const path = join(directory, 'policy.json')
    await writeTurnPolicy(path, turnPolicy(manifest(), ['inventory.example.com']))
    // A reader that opened the old policy keeps reading it whole; an in-place rewrite would not.
    const earlier = await open(path)
    testCleanup(t).after(() => earlier.close())
    await writeTurnPolicy(path, turnPolicy(manifest(), ['203.0.113.10']))
    assert.deepEqual(JSON.parse(await earlier.readFile('utf8')), {
      version: 2,
      route: 'claude',
      public_pages: false,
      protected_hosts: ['inventory.example.com'],
    })
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
      version: 2,
      route: 'claude',
      public_pages: false,
      protected_hosts: ['203.0.113.10'],
    })
    assert.deepEqual(await readdir(directory), ['policy.json'])
  })
})
