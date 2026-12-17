import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { VersionStore } from './credential-versions.ts'
import {
  claudeVersionRunner,
  credentialCommand,
  guestCommandAnswer,
  type RetireClient,
} from './credential-command.ts'
import type { TokenCheck } from './claude-token-check.ts'

useSystemClock()

describe('shared-vm-claude-versions-command', () => {
  const token = 'sk-ant-oat01-versions-command-sentinel'
  const other = 'sk-ant-oat01-versions-command-other'
  const owner = '11111111-1111-4111-8111-111111111111'
  const otherOwner = '22222222-2222-4222-8222-222222222222'

  async function store(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'claude-versions-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return new VersionStore(join(root, 'claude-versions', 'token'))
  }

  /** The turn keeper's retire socket: it refuses a version a run's journal names. */
  function keeper(inUse: Set<string> = new Set()) {
    const retired = new Set<string>()
    const released: string[] = []
    const client: RetireClient = {
      async retire(versionId) {
        if (inUse.has(versionId)) {
          return 'in_use'
        }
        retired.add(versionId)
        return 'retired'
      },
      async release(versionId) {
        retired.delete(versionId)
        released.push(versionId)
      },
    }
    return { client, retired, released }
  }

  function checked(answer: TokenCheck) {
    const seen: string[] = []
    const check = async (secret: string) => {
      seen.push(secret)
      return answer
    }
    return { check, seen }
  }

  function runner(
    versions: VersionStore,
    options: Partial<Parameters<typeof claudeVersionRunner>[0]> = {},
  ) {
    return claudeVersionRunner({
      store: versions,
      check: checked({ outcome: 'accepted', modelCount: 14 }).check,
      keeper: keeper().client,
      ...options,
    })
  }

  const command = (value: unknown) => credentialCommand('claude', value)

  test('a checked token becomes a held version: its ID and model count, never the token', async (t) => {
    const versions = await store(t)
    const { check, seen } = checked({ outcome: 'accepted', modelCount: 14 })
    const run = runner(versions, { check })
    const answer = await run(
      command({ provider: 'claude', action: 'check', kind: 'token', token, owner_id: owner }),
    )
    if (answer.provider !== 'claude' || answer.outcome !== 'held') {
      assert.fail(JSON.stringify(answer))
    }
    assert.match(answer.version_id, /^[0-9a-f]{32}$/)
    assert.strictEqual(answer.model_count, 14)
    assert.strictEqual(answer.checked, 'provider')
    assert.deepEqual(seen, [token])
    assert.notMatch(JSON.stringify(answer), /sentinel/)
    // Held, not chosen: the default doesn't move.
    assert.strictEqual((await versions.list()).default, null)
    assert.deepEqual(guestCommandAnswer('claude', answer), answer)
  })

  test('a refused or unavailable check stores nothing', async (t) => {
    for (const outcome of ['refused', 'unavailable'] as const) {
      const versions = await store(t)
      const run = runner(versions, { check: checked({ outcome }).check })
      const answer = await run(
        command({ provider: 'claude', action: 'check', kind: 'token', token, owner_id: owner }),
      )
      assert.deepEqual(
        answer,
        outcome === 'refused'
          ? { provider: 'claude', outcome: 'refused' }
          : { provider: 'claude', outcome: 'unavailable' },
      )
      assert.deepEqual((await versions.list()).versions, [])
    }
  })

  test('a full kind refuses the check after the provider accepted it, and says why', async (t) => {
    const versions = await store(t)
    for (let i = 0; i < 32; i += 1) {
      await versions.createSecret({
        secret: `sk-ant-oat01-full-${i}`,
        checked: 'provider',
        modelCount: 1,
      })
    }
    const answer = await runner(versions)(
      command({ provider: 'claude', action: 'check', kind: 'token', token, owner_id: owner }),
    )
    assert.deepEqual(answer, { provider: 'claude', outcome: 'version_limit' })
  })

  test('list reports the versions with their age, and the default with the epoch and generation', async (t) => {
    const versions = await store(t)
    const id = await versions.createSecret({ secret: token, checked: 'provider', modelCount: 14 })
    const state = await versions.setDefault(id)
    const answer = await runner(versions)(
      command({ provider: 'claude', action: 'list', kind: 'token' }),
    )
    assert.strictEqual(answer.outcome, 'versions')
    assert.ok(answer.outcome === 'versions')
    assert.deepEqual(answer.default, {
      version_id: id,
      epoch: state.epoch,
      generation: state.generation,
    })
    assert.strictEqual(answer.versions.length, 1)
    assert.strictEqual(answer.versions[0]!.version_id, id)
    assert.strictEqual(answer.versions[0]!.checked, 'provider')
    assert.ok(answer.versions[0]!.age_ms >= 0)
    assert.notMatch(JSON.stringify(answer), /sentinel/)
    assert.deepEqual(guestCommandAnswer('claude', answer), answer)
  })

  test('delete retires the version with the keeper, removes it, then releases it', async (t) => {
    const versions = await store(t)
    const id = await versions.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 14,
      ownerId: owner,
    })
    const turnKeeper = keeper()
    const run = runner(versions, { keeper: turnKeeper.client })
    const remove = () =>
      run(
        command({
          provider: 'claude',
          action: 'delete',
          kind: 'token',
          version_id: id,
          owner_id: owner,
        }),
      )
    assert.deepEqual(await remove(), { provider: 'claude', outcome: 'deleted', version_id: id })
    assert.deepEqual(turnKeeper.released, [id])
    assert.ok(!(await readdir(versions.directory)).includes(id))
    // Idempotent, and an unknown version reads as deleted.
    assert.deepEqual(await remove(), { provider: 'claude', outcome: 'deleted', version_id: id })
  })

  test('delete refuses a version a turn holds, the shared default, and another owner', async (t) => {
    const versions = await store(t)
    const held = await versions.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 14,
      ownerId: owner,
    })
    const chosen = await versions.createSecret({
      secret: other,
      checked: 'provider',
      modelCount: 14,
      ownerId: owner,
    })
    const foreign = await versions.createSecret({
      secret: 'sk-ant-oat01-versions-command-foreign',
      checked: 'provider',
      modelCount: 14,
      ownerId: otherOwner,
    })
    const unowned = await versions.createSecret({
      secret: 'sk-ant-oat01-versions-command-imported',
      checked: 'imported',
      modelCount: null,
    })
    await versions.setDefault(chosen)
    const turnKeeper = keeper(new Set([held]))
    const run = runner(versions, { keeper: turnKeeper.client })
    const remove = (versionId: string, callerOwner = owner) =>
      run(
        command({
          provider: 'claude',
          action: 'delete',
          kind: 'token',
          version_id: versionId,
          owner_id: callerOwner,
        }),
      )
    assert.deepEqual(await remove(held), { provider: 'claude', outcome: 'in_use' })
    assert.ok((await versions.list()).versions.some((version) => version.version_id === held))
    assert.deepEqual(await remove(chosen), { provider: 'claude', outcome: 'is_default' })
    assert.deepEqual(await remove(foreign), { provider: 'claude', outcome: 'not_owned' })
    assert.deepEqual(await remove(unowned), { provider: 'claude', outcome: 'not_owned' })
    // Refused before any retirement, so the keeper has nothing left journaled for them.
    assert.ok(!turnKeeper.retired.has(chosen))
    assert.ok(!turnKeeper.retired.has(foreign))
    assert.ok(!turnKeeper.retired.has(unowned))
    assert.strictEqual((await versions.list()).default, chosen)
  })

  test("today's read, save and remove create versions and move the default, at a revision", async (t) => {
    const versions = await store(t)
    const turnKeeper = keeper()
    const run = runner(versions, { keeper: turnKeeper.client })
    const read = await run(command({ provider: 'claude', action: 'read' }))
    assert.ok(read.outcome === 'read')
    assert.strictEqual(read.saved, false)
    assert.strictEqual(read.default.version_id, null)

    const saved = await run(
      command({ provider: 'claude', action: 'save', revision: read.revision, token }),
    )
    assert.ok(saved.outcome === 'saved')
    assert.notStrictEqual(saved.revision, read.revision)
    const first = (await versions.list()).default
    assert.match(first ?? '', /^[0-9a-f]{32}$/)
    assert.strictEqual(saved.default.version_id, first)

    // A save at the old revision is stale and changes nothing.
    const stale = await run(
      command({ provider: 'claude', action: 'save', revision: read.revision, token: other }),
    )
    assert.deepEqual(stale, { provider: 'claude', outcome: 'stale' })
    assert.strictEqual((await versions.list()).default, first)

    // A replacement deletes the version it replaces once the keeper grants it.
    const replaced = await run(
      command({ provider: 'claude', action: 'save', revision: saved.revision, token: other }),
    )
    assert.ok(replaced.outcome === 'saved')
    const listed = await versions.list()
    assert.notStrictEqual(listed.default, first)
    assert.deepEqual(
      listed.versions.map((version) => version.version_id),
      [listed.default],
    )

    const removed = await run(
      command({ provider: 'claude', action: 'remove', revision: replaced.revision }),
    )
    assert.ok(removed.outcome === 'removed')
    assert.strictEqual((await versions.list()).default, null)
    assert.deepEqual((await versions.list()).versions, [])
    const after = await run(command({ provider: 'claude', action: 'read' }))
    assert.ok(after.outcome === 'read')
    assert.strictEqual(after.saved, false)
    assert.strictEqual(after.revision, removed.revision)
  })

  test('a replaced version a turn still holds is kept for the clean-up, not deleted', async (t) => {
    const versions = await store(t)
    const first = await versions.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 14,
    })
    await versions.setDefault(first)
    const run = runner(versions, { keeper: keeper(new Set([first])).client })
    const read = await run(command({ provider: 'claude', action: 'read' }))
    assert.ok(read.outcome === 'read')
    const saved = await run(
      command({ provider: 'claude', action: 'save', revision: read.revision, token: other }),
    )
    assert.ok(saved.outcome === 'saved')
    assert.strictEqual((await versions.list()).versions.length, 2)
  })

  test('commands are decoded with exact keys, and a malformed one is refused', () => {
    for (const bad of [
      { provider: 'claude', action: 'check', kind: 'key', token },
      { provider: 'claude', action: 'check', kind: 'token', token, extra: 1 },
      { provider: 'claude', action: 'list' },
      {
        provider: 'claude',
        action: 'delete',
        kind: 'token',
        version_id: 'nope',
        owner_id: owner,
      },
      {
        provider: 'claude',
        action: 'delete',
        kind: 'token',
        version_id: 'a'.repeat(32),
        in_use_row_exists: false,
      },
      { provider: 'claude', action: 'delete', kind: 'token', version_id: 'a'.repeat(32) },
      { provider: 'codex', action: 'list', kind: 'token' },
    ]) {
      assert.throws(() => credentialCommand('claude', bad), /invalid_credential_command/)
    }
  })
})
