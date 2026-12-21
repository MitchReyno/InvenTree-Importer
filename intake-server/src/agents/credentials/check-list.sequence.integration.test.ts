import { assert, describe, test } from 'vitest'
import { runs } from '@invimport/test-kit'
import type { AgentCatalogModelDto } from '@invimport/contracts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { readModelCatalog } from '#/agents/model-catalog/api.service.ts'
import {
  beginVersionRead,
  storeVersionList,
  type VersionReadStart,
} from '#/agents/model-catalog/vm-catalog.repository.ts'
import { insertCheckList } from './check-list.repository.ts'

useSystemClock()

const SEEDS = Number(process.env.CHECK_LIST_SEQUENCE_SEEDS ?? runs('intake/check-list-sequence'))
const STEPS = 16
const kind = { provider: 'claude', authentication: 'api_key' } as const
const EVENTS = ['check', 'check_unlisted', 'save', 'read_begin', 'read_land', 'read_land'] as const

const model = (id: string): AgentCatalogModelDto => ({
  id,
  name: id,
  older: false,
  default: false,
  efforts: [],
  default_effort: null,
  usable: null,
})

type Fixture = Awaited<ReturnType<typeof processingFixture>>
type Row = { version_id: string; read_at: Date | null; ids: string[] | null }

/**
 * Checks, saves that adopt a held key and the worker's reads of the key in use, in any order, with
 * a read able to start before a save and land after it. After every step, no version's list ever
 * moves to an earlier read, and a save that adopts a listed key shows that list, current, at once.
 */
async function run(fixture: Fixture, seed: number, trace: string[]) {
  let random = seed
  const index = (length: number) => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0

    return Math.floor((random / 4294967296) * length)
  }
  const db = fixture.db.pool
  const held: { version: string; listed: string[] | null }[] = []
  const reads: VersionReadStart[] = []
  let made = 0
  let readCount = 0
  let before = new Map<string, Row>()

  const rows = async () =>
    new Map(
      (
        await db.query<{
          version_id: string
          read_at: Date | null
          models: AgentCatalogModelDto[] | null
        }>('SELECT version_id, read_at, models FROM agent_vm_model_catalog')
      ).rows.map((row) => [
        row.version_id,
        { ...row, ids: row.models?.map((entry) => entry.id) ?? null },
      ]),
    )
  const check = async () => {
    const after = await rows()
    for (const [version, row] of after) {
      const prior = before.get(version)
      if (prior?.read_at && row.read_at) {
        assert.isAtLeast(row.read_at.getTime(), prior.read_at.getTime(), version + ' went back')
      }
      if (prior?.ids && JSON.stringify(prior.ids) !== JSON.stringify(row.ids)) {
        assert.isAbove(row.read_at!.getTime(), prior.read_at!.getTime(), version + ' replaced')
      }
    }
    before = after
  }

  for (let step = 0; step < STEPS; step++) {
    const event = EVENTS[index(EVENTS.length)]!
    trace.push(event)
    if (event === 'check' || event === 'check_unlisted') {
      const version = (seed * 1000 + ++made).toString(16).padStart(32, '0')
      const listed = event === 'check' ? ['claude-checked-' + made] : null
      if (listed) {
        await insertCheckList(fixture.runner.pool, kind, version, listed.map(model))
      }
      await db.query(
        `INSERT INTO agent_credential_hold
          (provider,authentication,version_id,state,checked_at,expires_at,checked,model_count)
         VALUES ('claude','api_key',$1,'held',now()-interval '1 second',now()+interval '1 hour','provider',1)`,
        [version],
      )
      held.push({ version, listed })
    } else if (event === 'save' && held.length > 0) {
      const chosen = held.splice(index(held.length), 1)[0]!
      trace.push(chosen.listed ? 'listed' : 'unlisted')
      const revision = (await db.query('SELECT revision FROM agent_settings')).rows[0]?.revision
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision: String(revision ?? 0),
          selection: { ...kind, model: 'claude-opus-5-5' },
        }),
        page_save: 1,
        credentials: { claude: { api_key: { hold_id: chosen.version } } },
      })
      if (chosen.listed) {
        const view = (await readModelCatalog(fixture.api.pool, fixture.config)).claude
        assert.notStrictEqual(view.state, 'stale_sign_in')
        assert.deepEqual(
          view.models.map((entry) => entry.id),
          chosen.listed,
        )
      }
    } else if (event === 'read_begin') {
      const inUse = await db.query(
        "SELECT version_id FROM agent_credential_in_use WHERE provider='claude' AND authentication='api_key'",
      )
      const version = inUse.rows[0]?.version_id
      if (version) {
        reads.push(
          await beginVersionRead(fixture.runner.pool, { ...kind, version_id: version }, new Date()),
        )
      }
    } else if (event === 'read_land' && reads.length > 0) {
      const start = reads.splice(index(reads.length), 1)[0]!
      await storeVersionList(
        fixture.runner.pool,
        start,
        {
          failure: null,
          source: 'api',
          cliVersion: null,
          models: [model('claude-read-' + ++readCount)],
        },
        new Date(),
      )
    }
    await check()
  }
}

describe('credential-check-list-sequence', () => {
  test(
    'seeded checks, saves and reads never move a version to an earlier list',
    { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 },
    async () => {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const fixture = await processingFixture({
          profileId: 'shared-vm-agent/1',
          autoStart: false,
        })
        const trace: string[] = []
        try {
          await run(fixture, seed, trace)
        } catch (cause) {
          throw new Error('seed ' + seed + ': ' + trace.join(', '), { cause })
        } finally {
          await fixture.dispose()
        }
      }
    },
  )
})
