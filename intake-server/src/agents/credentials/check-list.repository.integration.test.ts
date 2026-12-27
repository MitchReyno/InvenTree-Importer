import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import type { AgentCatalogModelDto } from '@invimport/contracts'
import { activeHolds } from './credential-holds.repository.ts'
import { insertCheckList, removeSpentCheckLists } from './check-list.repository.ts'

useSystemClock()

describe('credential-check-list-repository', () => {
  const kind = { provider: 'claude', authentication: 'api_key' } as const
  const model = (id: string): AgentCatalogModelDto => ({
    id,
    name: id,
    older: false,
    default: false,
    efforts: [],
    default_effort: null,
    usable: null,
  })

  async function setup(t: TestContext) {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const hold = async (version: string, state = 'held', checkedAgo = '5 minutes') => {
      await fixture.db.pool.query(
        `INSERT INTO agent_credential_hold
          (provider,authentication,version_id,state,checked_at,expires_at,checked,model_count)
         VALUES ('claude','api_key',$1,$2,now()-$3::interval,now()+interval '50 minutes','provider',1)`,
        [version, state, checkedAgo],
      )
    }
    const save = (hold_id: string) =>
      saveAgentSettings(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision: '0',
          selection: { ...kind, model: 'claude-opus-5-5' },
        }),
        page_save: 1,
        credentials: { claude: { api_key: { hold_id } } },
      })
    const catalogue = async (version: string) =>
      (
        await fixture.db.pool.query(
          `SELECT models, source, read_at, refresh_requested_at IS NOT NULL AS requested,
             (SELECT checked_at FROM agent_credential_hold WHERE version_id=$1) AS checked_at
           FROM agent_vm_model_catalog WHERE version_id=$1`,
          [version],
        )
      ).rows[0]
    return { fixture, hold, save, catalogue }
  }

  test('the worker stores a check’s list, and the API reads it beside the hold', async (t) => {
    const { fixture, hold } = await setup(t)
    const version = 'a'.repeat(32)
    await insertCheckList(fixture.runner.pool, kind, version, [model('claude-opus-5-5')])
    await hold(version)
    const client = await fixture.api.pool.connect()
    try {
      const [row] = await activeHolds(client)
      assert.strictEqual(row?.hold_id, version)
      assert.deepEqual(row?.models, [model('claude-opus-5-5')])
    } finally {
      client.release()
    }
  })

  test('a save that adopts a listed hold publishes its list as read when it was checked', async (t) => {
    const { fixture, hold, save, catalogue } = await setup(t)
    const version = 'b'.repeat(32)
    await insertCheckList(fixture.runner.pool, kind, version, [model('claude-opus-5-5')])
    await hold(version)
    await save(version)
    const row = await catalogue(version)
    assert.deepEqual(row.models, [model('claude-opus-5-5')])
    assert.strictEqual(row.source, 'api')
    assert.strictEqual(row.read_at.getTime(), row.checked_at.getTime())
    // The read the save requests still runs, and replaces it.
    assert.strictEqual(row.requested, true)
  })

  test('a later list is never replaced, and a hold with no list publishes none', async (t) => {
    const { fixture, hold, save, catalogue } = await setup(t)
    const later = 'c'.repeat(32)
    await insertCheckList(fixture.runner.pool, kind, later, [model('claude-opus-5-5')])
    await hold(later)
    await fixture.db.pool.query(
      `INSERT INTO agent_vm_model_catalog (provider,authentication,version_id,models,source,read_at)
       VALUES ('claude','api_key',$1,$2,'api',now())`,
      [later, JSON.stringify([model('claude-sonnet-5-5')])],
    )
    await save(later)
    assert.deepEqual((await catalogue(later)).models, [model('claude-sonnet-5-5')])

    const unlisted = 'd'.repeat(32)
    await hold(unlisted)
    await saveAgentSettings(fixture.api.pool, fixture.config, {
      ...singleProvider({
        expected_revision: '1',
        selection: { ...kind, model: 'claude-opus-5-5' },
      }),
      page_save: 1,
      credentials: { claude: { api_key: { hold_id: unlisted } } },
    })
    const row = await catalogue(unlisted)
    assert.strictEqual(row.models, null)
    assert.strictEqual(row.requested, true)
  })

  test('a list goes with its deleted hold, or once no hold has named it for ten minutes', async (t) => {
    const { fixture, hold } = await setup(t)
    const [deleted, orphan, fresh, held] = ['1', '2', '3', '4'].map((c) => c.repeat(32))
    for (const version of [deleted, orphan, fresh, held]) {
      await insertCheckList(fixture.runner.pool, kind, version, [model('claude-opus-5-5')])
    }
    await hold(deleted, 'deleted')
    await hold(held, 'held')
    await fixture.db.pool.query(
      `UPDATE agent_credential_check_list SET written_at=now()-interval '11 minutes'
        WHERE version_id=ANY($1::text[])`,
      [[orphan, held]],
    )
    await removeSpentCheckLists(fixture.runner.pool)
    const left = await fixture.db.pool.query(
      'SELECT version_id FROM agent_credential_check_list ORDER BY version_id',
    )
    assert.deepEqual(
      left.rows.map((row) => row.version_id),
      [fresh, held],
    )
  })
})
