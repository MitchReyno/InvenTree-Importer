import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { saveAgentPage } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { systemClock } from '#/time/clock.ts'
import { useClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { cleanCredentialKind } from './credential-cleanup.service.ts'
import type { CommandRunner } from './credential-command-channel.ts'
import { VersionStore } from '#/agents/shared-vm/credentials/credential-versions.ts'
import { claudeVersionRunner } from '#/agents/shared-vm/credentials/credential-command.ts'

describe('credential-cleanup', () => {
  test('a save while listing protects the adopted version and a deleted expired hold stays expired', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const { pool } = fixture.db
    const provider = 'claude'
    const authentication = 'api_key'
    const adopted = 'a'.repeat(32)
    const expired = 'b'.repeat(32)
    for (const version of [adopted, expired]) {
      await pool.query(
        `INSERT INTO agent_credential_hold
        (provider,authentication,version_id,state,checked_at,expires_at,checked)
        VALUES ('claude','api_key',$1,'held',now()-interval '2 hours',now()+interval '1 minute','provider')`,
        [version],
      )
    }
    const save = (expected_revision: string, hold_id: string) =>
      saveAgentPage(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision,
          selection: { provider, authentication, model: 'sonnet' },
        }),
        page_save: 1,
        credentials: { claude: { api_key: { hold_id } } },
      })
    const expectExpired = () =>
      expect(save('1', expired)).rejects.toMatchObject({
        problems: [{ field: 'credentials.claude.api_key', code: 'expired_hold' }],
      })
    const deleted: string[] = []
    // shared-vm/credentials/api-key.ts lists checked versions and answers a successful delete by ID.
    await cleanCredentialKind(
      fixture.runner.pool,
      { provider, authentication },
      async (command) => {
        if (command.action === 'list') {
          await save('0', adopted)
          await pool.query("UPDATE agent_credential_hold SET expires_at=now()-interval '1 second'")
          return {
            provider,
            kind: 'key',
            outcome: 'versions',
            default: { version_id: null, epoch: adopted, generation: 0 },
            versions: [adopted, expired].map((version_id) => ({
              version_id,
              age_ms: 7200000,
              checked: 'provider' as const,
              model_count: 5,
              owner_id: null,
            })),
          }
        }
        if (command.action !== 'delete') throw new Error('unexpected_command')
        await expectExpired()
        deleted.push(command.version_id)
        return { provider, kind: 'key', outcome: 'deleted', version_id: command.version_id }
      },
    )
    assert.deepEqual(deleted, [expired])
    await expectExpired()
    const rows = await pool.query(
      'SELECT version_id,state FROM agent_credential_hold ORDER BY version_id',
    )
    assert.deepEqual(rows.rows, [
      { version_id: adopted, state: 'adopted' },
      { version_id: expired, state: 'deleted' },
    ])
  })

  test('cleanup retries lost deletes, including absent records, and protects live choices', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const pool = fixture.db.pool
    const states = ['released', 'held', 'retired', 'retired', 'adopted', 'held', 'deleting']
    const id = (index: number) => String(index).repeat(32)
    for (const [index, state] of states.entries()) {
      await pool.query(
        `INSERT INTO agent_credential_hold
      (version_id,provider,authentication,checked_at,expires_at,checked,state,changed_at)
      VALUES ($1,'claude','api_key',now()-interval '2 hours',
        CASE WHEN $3 THEN now()-interval '1 minute' ELSE now()+interval '1 hour' END,
        'provider',$2,CASE WHEN $4 THEN now()-interval '11 minutes' ELSE now() END)`,
        [id(index), state, index === 1, index === 2],
      )
    }
    await pool.query(
      "INSERT INTO agent_credential_in_use(provider,authentication,version_id) VALUES ('claude','api_key',$1)",
      [id(4)],
    )
    const kind = { provider: 'claude', authentication: 'api_key' } as const
    const deleted: string[] = []
    let lose = true
    const send: CommandRunner = async (command) => {
      const provider = 'claude'
      // shared-vm/credentials/credential-command.ts list and idempotent delete after a guest reset.
      if (command.action === 'list') {
        const lock = await pool.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('agent-vm-credentials',0)) AS free",
        )
        assert.ok(lock.rows[0].free)
        return {
          provider,
          kind: 'key',
          outcome: 'versions',
          default: { version_id: null, generation: 0, epoch: 'a'.repeat(32) },
          versions: [],
        }
      }
      assert.strictEqual(command.action, 'delete')
      if (command.action !== 'delete') throw new Error('unexpected_command')
      assert.match(command.owner_id, /^[0-9a-f-]{36}$/)
      deleted.push(command.version_id)
      if (lose) return { provider, outcome: 'lost' }
      return { provider, kind: 'key', outcome: 'deleted', version_id: command.version_id }
    }
    const run = () => cleanCredentialKind(fixture.runner.pool, kind, send)
    const read = async () =>
      (await pool.query('SELECT state,expired FROM agent_credential_hold ORDER BY version_id')).rows
    await run()
    assert.deepEqual(deleted.sort(), [0, 1, 2, 6].map(id))
    assert.deepEqual(
      (await read()).map((row) => row.state),
      ['deleting', 'deleting', 'deleting', 'retired', 'adopted', 'held', 'deleting'],
    )
    lose = false
    deleted.length = 0
    await run()
    assert.deepEqual(deleted.sort(), [0, 1, 2, 6].map(id))
    assert.deepEqual(
      (await read()).map((row) => row.state),
      ['deleted', 'deleted', 'deleted', 'retired', 'adopted', 'held', 'deleted'],
    )
    assert.strictEqual((await read())[1].expired, true)
    deleted.length = 0
    await run()
    assert.deepEqual(deleted, [])
  })

  test('two isolated databases sharing one simulated guest isolate cleanup, lost checks, and shared defaults', async (t) => {
    const dbA = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => dbA.dispose())
    const dbB = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => dbB.dispose())

    const provider = 'claude' as const
    const authentication = 'api_key' as const
    const kind = { provider, authentication } as const
    const sharedDefault = 'd'.repeat(32)
    const importedExtra = 'e'.repeat(32)
    const activeInB = 'b'.repeat(32)
    const activeInA = 'a'.repeat(32)
    const lostFromA = 'f'.repeat(32)

    // Both databases observe the same shared guest default before either chooses its own version.
    for (const fixture of [dbA, dbB]) {
      await fixture.db.pool.query(
        `INSERT INTO agent_credential_observed_default
           (provider, authentication, version_id, epoch, generation, request_order)
         VALUES ('claude', 'api_key', $1, $2, 1, 1)`,
        [sharedDefault, '1'.repeat(32)],
      )
    }

    // Seed held versions in their respective databases.
    await dbA.db.pool.query(
      `INSERT INTO agent_credential_hold
         (provider, authentication, version_id, state, checked_at, expires_at, checked)
       VALUES ('claude', 'api_key', $1, 'held', now() - interval '5 minutes', now() + interval '55 minutes', 'provider')`,
      [activeInA],
    )
    await dbB.db.pool.query(
      `INSERT INTO agent_credential_hold
         (provider, authentication, version_id, state, checked_at, expires_at, checked)
       VALUES ('claude', 'api_key', $1, 'held', now() - interval '5 minutes', now() + interval '55 minutes', 'provider')`,
      [activeInB],
    )

    // Both databases adopt their own versions, moving off the shared default.
    await saveAgentPage(dbA.api.pool, dbA.config, {
      ...singleProvider({
        expected_revision: '0',
        selection: { provider, authentication, model: 'sonnet' },
      }),
      page_save: 1,
      credentials: { claude: { api_key: { hold_id: activeInA } } },
    })
    await saveAgentPage(dbB.api.pool, dbB.config, {
      ...singleProvider({
        expected_revision: '0',
        selection: { provider, authentication, model: 'sonnet' },
      }),
      page_save: 1,
      credentials: { claude: { api_key: { hold_id: activeInB } } },
    })

    // Query each database's immutable owner identity (fails RED until migration 0077 adds agent_credential_owner).
    const ownerA = (
      await dbA.db.pool.query<{ owner_id: string }>('SELECT owner_id FROM agent_credential_owner')
    ).rows[0]?.owner_id
    const ownerB = (
      await dbB.db.pool.query<{ owner_id: string }>('SELECT owner_id FROM agent_credential_owner')
    ).rows[0]?.owner_id
    assert.ok(ownerA && ownerB && ownerA !== ownerB)

    let lostAgeMs = 30 * 60 * 1000
    const guestVersions = new Map<
      string,
      { owner_id: string | null; checked: 'provider' | 'imported'; age_ms: () => number }
    >([
      [sharedDefault, { owner_id: null, checked: 'imported', age_ms: () => 2 * 60 * 60 * 1000 }],
      [importedExtra, { owner_id: null, checked: 'imported', age_ms: () => 2 * 60 * 60 * 1000 }],
      [activeInA, { owner_id: ownerA, checked: 'provider', age_ms: () => 2 * 60 * 60 * 1000 }],
      [activeInB, { owner_id: ownerB, checked: 'provider', age_ms: () => 2 * 60 * 60 * 1000 }],
      [lostFromA, { owner_id: ownerA, checked: 'provider', age_ms: () => lostAgeMs }],
    ])

    // Models shared-vm/credentials/api-key.ts list and ownership-checked delete.
    const guestSend: CommandRunner = async (command) => {
      if (command.action === 'list') {
        return {
          provider,
          kind: 'key',
          outcome: 'versions',
          default: { version_id: sharedDefault, epoch: '1'.repeat(32), generation: 1 },
          versions: [...guestVersions.entries()].map(([version_id, info]) => ({
            version_id,
            age_ms: info.age_ms(),
            checked: info.checked,
            model_count: 5,
            owner_id: info.owner_id,
          })),
        }
      }
      assert.strictEqual(command.action, 'delete')
      if (command.action !== 'delete') throw new Error('unexpected_command')
      const entry = guestVersions.get(command.version_id)
      if (!entry) {
        return { provider, kind: 'key', outcome: 'deleted', version_id: command.version_id }
      }
      if (command.version_id === sharedDefault) {
        return { provider, kind: 'key', outcome: 'is_default' }
      }
      if (entry.owner_id === null || entry.owner_id !== command.owner_id) {
        return { provider, kind: 'key', outcome: 'not_owned' }
      }
      guestVersions.delete(command.version_id)
      return { provider, kind: 'key', outcome: 'deleted', version_id: command.version_id }
    }

    // At 30 min: A's lost check survives; shared default, imported, and B's active version survive.
    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    assert.ok(guestVersions.has(sharedDefault))
    assert.ok(guestVersions.has(importedExtra))
    assert.ok(guestVersions.has(activeInB))
    assert.ok(guestVersions.has(activeInA))
    assert.ok(guestVersions.has(lostFromA))

    // At 61 min: B cannot delete A's lost check; A deletes ONLY its own lost check.
    lostAgeMs = 61 * 60 * 1000
    await cleanCredentialKind(dbB.runner.pool, kind, guestSend)
    assert.ok(guestVersions.has(lostFromA))
    assert.ok(guestVersions.has(sharedDefault))
    assert.ok(guestVersions.has(importedExtra))
    assert.ok(guestVersions.has(activeInA))
    assert.ok(guestVersions.has(activeInB))

    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    assert.strictEqual(guestVersions.has(lostFromA), false)
    assert.ok(guestVersions.has(sharedDefault))
    assert.ok(guestVersions.has(importedExtra))
    assert.ok(guestVersions.has(activeInA))
    assert.ok(guestVersions.has(activeInB))

    // Neither database synthesized an imported retirement row for the shared default.
    for (const fixture of [dbA, dbB]) {
      const defaultRows = await fixture.db.pool.query(
        'SELECT version_id FROM agent_credential_hold WHERE version_id = $1',
        [sharedDefault],
      )
      assert.deepEqual(defaultRows.rows, [])
    }
  })

  test('two databases against a real guest store cover refused deletes, retirement grace, lost replies and reset', async (t) => {
    const dbA = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => dbA.dispose())
    const dbB = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => dbB.dispose())

    const root = await mkdtemp(join(tmpdir(), 'two-db-cleanup-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    // The guest store and the cleanup share the process's wall clock; it starts at the real time.
    let nowMs = Date.now()
    useClock(t, { ...systemClock, wallNow: () => new Date(nowMs), epochMs: () => nowMs })
    const store = new VersionStore(join(root, 'claude-versions', 'token'))
    const inUse = new Set<string>()
    const runner = claudeVersionRunner({
      store,
      check: async () => ({ outcome: 'accepted', modelCount: 10 }),
      keeper: {
        retire: async (id) => (inUse.has(id) ? 'in_use' : 'retired'),
        release: async () => {},
      },
    })
    const guestSend: CommandRunner = async (command) => runner(command)

    const ownerA = (
      await dbA.db.pool.query<{ owner_id: string }>('SELECT owner_id FROM agent_credential_owner')
    ).rows[0]!.owner_id
    const ownerB = (
      await dbB.db.pool.query<{ owner_id: string }>('SELECT owner_id FROM agent_credential_owner')
    ).rows[0]!.owner_id

    // Seed an imported shared default on the guest (owner_id: null).
    const sharedDefault = await store.createSecret({
      secret: 'sk-ant-oat01-shared-default-token',
      checked: 'imported',
      modelCount: null,
    })
    await store.setDefault(sharedDefault)

    // DB A checks two tokens: vA1 (adopted then retired) and vA2 (replacement), plus vLost (reply lost).
    const check = async (token: string, owner_id: string) => {
      const res = await runner({
        provider: 'claude',
        action: 'check',
        kind: 'token',
        token,
        owner_id,
      })
      assert.ok(res.outcome === 'held')
      return res.version_id
    }
    const vA1 = await check('sk-ant-oat01-db-a-first-token', ownerA)
    const vA2 = await check('sk-ant-oat01-db-a-second-token', ownerA)
    const vLost = await check('sk-ant-oat01-db-a-lost-reply', ownerA)
    const vB1 = await check('sk-ant-oat01-db-b-active-token', ownerB)

    const seedHold = async (pool: typeof dbA.db.pool, versionId: string) => {
      await pool.query(
        `INSERT INTO agent_credential_hold
           (provider, authentication, version_id, state, checked_at, expires_at, checked)
         VALUES ('claude', 'subscription', $1, 'held', now(), now() + interval '1 hour', 'provider')`,
        [versionId],
      )
    }
    await seedHold(dbA.db.pool, vA1)
    await seedHold(dbA.db.pool, vA2)
    await seedHold(dbB.db.pool, vB1)

    const kind = { provider: 'claude', authentication: 'subscription' } as const
    const saveSub = (fixture: typeof dbA, expected_revision: string, hold_id: string) =>
      saveAgentPage(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision,
          selection: { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
        }),
        page_save: 1,
        credentials: { claude: { subscription: { hold_id } } },
      })

    // A adopts vA1, then replaces with vA2 (retiring vA1). B adopts vB1.
    await saveSub(dbA, '0', vA1)
    await saveSub(dbA, '1', vA2)
    await saveSub(dbB, '0', vB1)

    // Before 10-minute retirement grace and 1-hour lost-reply window, nothing is deleted.
    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    const beforeGrace = (await store.list()).versions.map((v) => v.version_id)
    assert.strictEqual(beforeGrace.length, 5)
    assert.ok(beforeGrace.includes(vLost))

    // Past 10-minute retirement grace, while keeper holds vA1 in_use: A marks deleting, guest refuses.
    await dbA.db.pool.query(
      `UPDATE agent_credential_hold SET changed_at = now() - interval '11 minutes' WHERE version_id = $1`,
      [vA1],
    )
    inUse.add(vA1)
    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    assert.strictEqual(
      (
        await dbA.db.pool.query('SELECT state FROM agent_credential_hold WHERE version_id = $1', [
          vA1,
        ])
      ).rows[0].state,
      'deleting',
    )
    assert.ok((await store.list()).versions.some((v) => v.version_id === vA1))

    // Once keeper releases vA1 and guest clock advances 61 minutes:
    // B's cleanup cannot touch vA1, vLost, vA2, or sharedDefault.
    inUse.delete(vA1)
    nowMs += 61 * 60 * 1000
    await cleanCredentialKind(dbB.runner.pool, kind, guestSend)
    assert.strictEqual((await store.list()).versions.length, 5)

    // A's cleanup deletes vA1 (retired + released) and vLost (owned orphan > 1h),
    // leaving sharedDefault, vA2, and vB1 untouched.
    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    const remaining = (await store.list()).versions.map((v) => v.version_id).sort()
    assert.deepEqual(remaining, [sharedDefault, vA2, vB1].sort())
    assert.strictEqual(
      (
        await dbA.db.pool.query('SELECT state FROM agent_credential_hold WHERE version_id = $1', [
          vA1,
        ])
      ).rows[0].state,
      'deleted',
    )

    // Guest reset: wipe store while DB A has a deleting record; next cleanup settles it to deleted.
    const vReset = '9'.repeat(32)
    await dbA.db.pool.query(
      `INSERT INTO agent_credential_hold
         (provider, authentication, version_id, state, checked_at, expires_at, checked)
       VALUES ('claude', 'subscription', $1, 'deleting', now() - interval '2 hours', now() - interval '1 hour', 'provider')`,
      [vReset],
    )
    await rm(store.directory, { recursive: true, force: true })
    await cleanCredentialKind(dbA.runner.pool, kind, guestSend)
    assert.strictEqual(
      (
        await dbA.db.pool.query('SELECT state FROM agent_credential_hold WHERE version_id = $1', [
          vReset,
        ])
      ).rows[0].state,
      'deleted',
    )
  })
})
