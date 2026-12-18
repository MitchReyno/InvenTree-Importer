import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { guestProviderStatus } from '#/agents/shared-vm/provider-status.ts'
import { claudeStatusReader } from './credential-status.ts'
import { VersionStore } from './credential-versions.ts'

useSystemClock()

describe('credential-status', () => {
  test("Claude's answer names the version, its save time and the default, and the decoder takes it", async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'credential-status-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const tokens = new VersionStore(join(root, 'token'))
    const read = claudeStatusReader(tokens)
    const signal = new AbortController().signal

    const empty = await tokens.list()
    const notSaved = await read(signal)
    assert.deepEqual(notSaved, {
      provider: 'claude',
      state: 'not_saved',
      version_id: null,
      default: { version_id: null, epoch: empty.epoch, generation: 0 },
    })
    assert.deepEqual(guestProviderStatus('claude', notSaved), notSaved)

    const first = await tokens.createSecret({
      secret: 'sk-ant-oat01-credential-status',
      checked: 'provider',
      modelCount: 3,
    })
    await tokens.setDefault(first)
    const listed = await tokens.list()
    const saved = await read(signal)
    assert.deepEqual(saved, {
      provider: 'claude',
      state: 'saved',
      saved_at: listed.versions[0]!.created_at,
      version_id: first,
      default: { version_id: first, epoch: listed.epoch, generation: 1 },
    })
    assert.deepEqual(guestProviderStatus('claude', saved), saved)

    // A version that doesn't exist is not saved, beside the same default.
    assert.deepEqual(await read(signal, 'b'.repeat(32)), {
      provider: 'claude',
      state: 'not_saved',
      version_id: null,
      default: { version_id: first, epoch: listed.epoch, generation: 1 },
    })
  })
})
