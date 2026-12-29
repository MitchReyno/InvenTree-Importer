import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { AgentSettingsUpdateDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import {
  lotsPerSession,
  readAgentSettings,
  saveAgentSettings,
  unsavedAgentSettings,
} from './settings.service.ts'
import { migrate } from '#/operations/migrate.service.ts'
import {
  bothProviders,
  queueLotAttempt,
  inputManifest,
} from '#test/support/agent-settings-batch.ts'
import { withEfforts, withoutEfforts } from '#test/support/agent-effort.ts'
import {
  RESEARCH_A,
  IMAGES,
  withInstructions,
  currentRevision,
  saveInstructions,
} from '#test/support/step-instructions.ts'
import type { Fixture } from '#test/support/lot-pipeline.ts'

useSystemClock()

describe('saving and reading agent settings', () => {
  /** A save sent once answers with the settings, never a resend's receipt. */
  async function saveFresh(fixture: Fixture, input: AgentSettingsUpdateDto) {
    const result = await saveAgentSettings(fixture.api.pool, fixture.config, input)
    assert.ok(!('replayed' in result))
    return result
  }

  const legacyColumns = async (fixture: Fixture) =>
    (
      await fixture.db.pool.query<{ provider: string; authentication: string; model: string }>(
        'SELECT provider,authentication,model FROM agent_settings',
      )
    ).rows[0]

  test('both providers, step choices and the new fields round-trip under one revision', async () => {
    const fixture = await processingFixture()
    try {
      const saved = await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const {
        page_save: _page,
        expected_revision: _,
        save_id: _saveId,
        ...fields
      } = bothProviders('0')
      assert.deepEqual(saved, { revision: '1', ...fields })
      assert.deepEqual(await readAgentSettings(fixture.api.pool, fixture.config), saved)
      // The rollback columns follow the default provider.
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
      })
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0')),
      ).rejects.toMatchObject({
        message: 'revision_conflict',
      })
      const next = await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...bothProviders('1'),
        default_provider: 'codex',
      })
      assert.strictEqual(next.revision, '2')
      assert.deepEqual(await legacyColumns(fixture), {
        provider: 'codex',
        authentication: 'api_key',
        model: 'gpt-6.1-sol',
      })
    } finally {
      await fixture.dispose()
    }
  })

  test('settings that could seal an unusable selection are refused and change nothing', async () => {
    const fixture = await processingFixture()
    try {
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      const base = bothProviders('1')
      const off = { ...base.providers.codex, enabled: false }
      const cases: [string, AgentSettingsUpdateDto][] = [
        ['a provider on with no default', { ...base, default_provider: null }],
        [
          'the default provider off',
          {
            ...base,
            providers: { ...base.providers, codex: off },
            default_provider: 'codex',
            stage_selections: {},
          },
        ],
        [
          'no provider on but a default set',
          {
            ...base,
            providers: { claude: { ...base.providers.claude, enabled: false }, codex: off },
            stage_selections: {},
          },
        ],
        [
          'a step on a provider that is off',
          { ...base, providers: { ...base.providers, codex: off } },
        ],
        [
          'a provider on with an invalid model',
          {
            ...base,
            providers: {
              ...base.providers,
              claude: { ...base.providers.claude, default_model: 'not a model' },
            },
          },
        ],
        [
          'a step with an invalid model',
          { ...base, stage_selections: { images: { provider: 'claude', model: '' } } },
        ],
      ]
      for (const [name, input] of cases) {
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, input),
          name,
        ).rejects.toMatchObject({ message: 'invalid_agent_settings' })
      }
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '1')
    } finally {
      await fixture.dispose()
    }
  })

  test('lots per session read as 5 and 8 before any save, and a save of new values reads back', async () => {
    const fixture = await processingFixture()
    try {
      const before = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(before.lots_per_session, { research: 5, images: 8 })
      assert.strictEqual(lotsPerSession(before, 'research'), 5)
      assert.strictEqual(lotsPerSession(before, 'images'), 8)

      const first = await saveFresh(fixture, bothProviders('0'))
      assert.deepEqual(first.lots_per_session, { research: 5, images: 8 })
      const saved = await saveFresh(fixture, {
        ...bothProviders('1'),
        lots_per_session: { research: 1, images: 20 },
      })
      assert.strictEqual(saved.revision, '2')

      const after = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.deepEqual(after.lots_per_session, { research: 1, images: 20 })
      assert.strictEqual(lotsPerSession(after, 'research'), 1)
      assert.strictEqual(lotsPerSession(after, 'images'), 20)
    } finally {
      await fixture.dispose()
    }
  })

  test('lots per session outside 1 to 20 are refused and nothing is saved', async () => {
    const fixture = await processingFixture()
    try {
      await saveFresh(fixture, bothProviders('0'))
      for (const lots_per_session of [
        { research: 0, images: 8 },
        { research: 5, images: 21 },
      ]) {
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, {
            ...bothProviders('1'),
            lots_per_session,
          }),
        ).rejects.toMatchObject({ message: 'invalid_contract' })
      }
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '1')
      assert.deepEqual(current.lots_per_session, { research: 5, images: 8 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a resend of a lots per session save replays its receipt, and other lots are a mismatch', async () => {
    const fixture = await processingFixture()
    try {
      await saveFresh(fixture, bothProviders('0'))
      const save = { ...bothProviders('1'), lots_per_session: { research: 3, images: 12 } }
      await saveFresh(fixture, save)

      const resend = await saveAgentSettings(fixture.api.pool, fixture.config, save)
      assert.deepEqual(resend, { save_id: save.save_id, revision: '2', replayed: true })
      // The digest covers the lots, so the same save ID with other lots is refused.
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...save,
          lots_per_session: { research: 3, images: 13 },
        }),
      ).rejects.toMatchObject({ message: 'save_receipt_mismatch' })
      const current = await readAgentSettings(fixture.api.pool, fixture.config)
      assert.strictEqual(current.revision, '2')
      assert.deepEqual(current.lots_per_session, { research: 3, images: 12 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a style over 500 characters is refused and nothing is saved', async () => {
    const fixture = await processingFixture()
    try {
      await expect(
        saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders('0'),
          part_description_style: 'x'.repeat(501),
        }),
      ).rejects.toMatchObject({ message: 'invalid_contract' })
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
    } finally {
      await fixture.dispose()
    }
  })

  const SETTINGS_MIGRATION = '0032_settings_debug_mode.sql'

  async function migrateBeforeSettings(pool: import('pg').Pool) {
    const directory = new URL('../../migrations/', import.meta.url)
    await pool.query(
      'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
    )
    const names = (await readdir(directory))
      .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name) && name < SETTINGS_MIGRATION)
      .sort()
    for (const name of names) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      await pool.query(sql)
      await pool.query('INSERT INTO schema_migration VALUES ($1,$2)', [
        name,
        createHash('sha256').update(sql).digest('hex'),
      ])
    }
  }

  test('migration 0032 carries an existing selection over to its provider, on', async () => {
    const db = await isolatedDatabase({ migrate: false })
    try {
      await migrateBeforeSettings(db.pool)
      const identity = await seedAuthority(db.pool)
      const binding = {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      }
      // A model outside the suggestion lists carries over unchanged.
      await db.pool.query(
        `INSERT INTO agent_settings(actor_id,target_id,target_context_id,revision,provider,authentication,model,session_concurrency)
       VALUES($1,$2,$3,7,'codex','api_key','gpt-test-one',2)`,
        [identity.actor, identity.target, identity.context],
      )
      await migrate(db.pool)
      assert.deepEqual(await readAgentSettings(db.pool, binding), {
        revision: '7',
        providers: {
          claude: { enabled: false, authentication: 'subscription', default_model: 'sonnet' },
          codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-test-one' },
        },
        default_provider: 'codex',
        stage_selections: {},
        // Added by 0045: a row saved before it has no step instructions.
        stage_instructions: {},
        session_concurrency: 2,
        // Added by 0062: a row saved before it reads the column defaults.
        lots_per_session: { research: 5, images: 8 },
        new_batch_instructions: '',
        part_description_style: '',
        auto_tags_default: false,
        low_confidence: 'provisional',
        important_fields: ['quantity'],
        // Added by 0034: a row saved before it reads web research as on.
        web: { public_pages: true, prefer_datasheets: true },
      })
    } finally {
      await db.dispose()
    }
  })

  test('each actor reads only its own provider rows', async () => {
    const fixture = await processingFixture()
    try {
      const other = randomUUID()
      await fixture.db.pool.query('INSERT INTO operator VALUES ($1,$2,$3)', [
        other,
        'development',
        `fixture-${other}`,
      ])
      const otherScope = { ...fixture.config, actorId: other }
      await saveAgentSettings(fixture.api.pool, fixture.config, bothProviders('0'))
      await saveAgentSettings(fixture.api.pool, otherScope, {
        ...bothProviders('0'),
        providers: {
          claude: { enabled: true, authentication: 'api_key', default_model: 'opus' },
          codex: { enabled: false, authentication: 'subscription', default_model: 'gpt-6-astra' },
        },
        stage_selections: {},
      })
      for (const lock of [false, true]) {
        const mine = await readAgentSettings(fixture.api.pool, fixture.config, lock)
        assert.deepEqual(mine.providers, bothProviders('0').providers, `lock ${lock}`)
        const theirs = await readAgentSettings(fixture.api.pool, otherScope, lock)
        assert.strictEqual(theirs.providers.claude.default_model, 'opus')
        assert.strictEqual(theirs.providers.codex.enabled, false)
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('an over-long model or text with a NUL is an invalid settings error', async () => {
    const fixture = await processingFixture()
    try {
      const long = 'm'.repeat(129)
      const base = bothProviders('0')
      for (const input of [
        {
          ...base,
          stage_selections: { images: { provider: 'claude' as const, model: 'm'.repeat(2000) } },
        },
        { ...base, part_description_style: 'Type\u0000value' },
        { ...base, new_batch_instructions: 'Count\u0000reels' },
        { ...base, new_batch_instructions: 'Count \ud800 reels' },
        {
          ...base,
          providers: {
            ...base.providers,
            claude: { ...base.providers.claude, default_model: long },
          },
        },
        { ...base, stage_selections: { images: { provider: 'claude' as const, model: long } } },
      ]) {
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, input),
        ).rejects.toMatchObject({
          message: 'invalid_agent_settings',
        })
      }
      assert.strictEqual((await readAgentSettings(fixture.api.pool, fixture.config)).revision, '0')
    } finally {
      await fixture.dispose()
    }
  })

  test('web research reads as on before any save, and a save keeps its values', async () => {
    const fixture = await processingFixture()
    try {
      assert.deepEqual(unsavedAgentSettings().web, { public_pages: true, prefer_datasheets: true })
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, {
        public_pages: true,
        prefer_datasheets: true,
      })
      const first = await saveFresh(
        fixture,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
        }),
      )
      // Saving other settings leaves web research on.
      assert.deepEqual(first.web, { public_pages: true, prefer_datasheets: true })
      const off = { public_pages: false, prefer_datasheets: false }
      const saved = await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: '1',
          selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
          web: off,
        }),
      )
      assert.strictEqual(saved.revision, '2')
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, off)
      // A stale revision is refused and changes nothing.
      await expect(
        saveAgentSettings(
          fixture.api.pool,
          fixture.config,
          singleProvider({
            expected_revision: '1',
            selection: { provider: 'claude', authentication: 'api_key', model: 'sonnet' },
          }),
        ),
      ).rejects.toMatchObject({ message: 'revision_conflict' })
      assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, off)
    } finally {
      await fixture.dispose()
    }
  })

  test('each mixed web research pair saves, reads back and seals as saved', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const pairs = [
        { public_pages: false, prefer_datasheets: true },
        { public_pages: true, prefer_datasheets: false },
      ]
      const lots = [capture.packetA.id, capture.packetB.id]
      for (const [index, web] of pairs.entries()) {
        const revision = (await readAgentSettings(fixture.api.pool, fixture.config)).revision
        await saveAgentSettings(fixture.api.pool, fixture.config, {
          ...bothProviders(revision),
          web,
        })
        assert.deepEqual((await readAgentSettings(fixture.api.pool, fixture.config)).web, web)
        const attempt = await queueLotAttempt(
          fixture,
          capture,
          lots[index],
          'research',
          undefined,
          'shared-vm-agent/4',
        )
        assert.deepEqual((await inputManifest(fixture, attempt.inputId)).web, web)
      }
    } finally {
      await fixture.dispose()
    }
  })

  describe('saved efforts', () => {
    test('step and provider efforts save, read back and replay through the save receipts', async () => {
      const fixture = await processingFixture()
      try {
        const first = withEfforts('0')
        const saved = await saveAgentSettings(fixture.api.pool, fixture.config, first)
        const {
          page_save: _page,
          expected_revision: _revision,
          save_id: _saveId,
          ...fields
        } = first
        assert.deepEqual(saved, { revision: '1', ...fields })
        assert.deepEqual(await readAgentSettings(fixture.api.pool, fixture.config), saved)
        const stored = await fixture.db.pool.query<{ provider: string; default_effort: string }>(
          'SELECT provider,default_effort FROM agent_provider_settings ORDER BY provider',
        )
        assert.deepEqual(stored.rows, [
          { provider: 'claude', default_effort: 'high' },
          { provider: 'codex', default_effort: 'medium' },
        ])
        // A resend is answered from its receipt; the same save ID with another effort is refused.
        assert.deepEqual(await saveAgentSettings(fixture.api.pool, fixture.config, first), {
          save_id: first.save_id,
          revision: '1',
          replayed: true,
        })
        const changed = withEfforts('0', first.save_id)
        changed.providers.claude.default_effort = 'max'
        await expect(
          saveAgentSettings(fixture.api.pool, fixture.config, changed),
        ).rejects.toMatchObject({
          message: 'save_receipt_mismatch',
        })
        // Default clears a saved effort.
        const cleared = await saveAgentSettings(
          fixture.api.pool,
          fixture.config,
          withoutEfforts('1'),
        )
        const {
          page_save: _nextPage,
          expected_revision: _next,
          save_id: _nextId,
          ...clearedFields
        } = withoutEfforts('1')
        assert.deepEqual(cleared, { revision: '2', ...clearedFields })
        const nulls = await fixture.db.pool.query(
          'SELECT 1 FROM agent_provider_settings WHERE default_effort IS NOT NULL',
        )
        assert.strictEqual(nulls.rowCount, 0)
      } finally {
        await fixture.dispose()
      }
    })

    test('the column refuses an effort of the wrong shape, as the contract does', async () => {
      const fixture = await processingFixture()
      try {
        await saveAgentSettings(fixture.api.pool, fixture.config, withEfforts('0'))
        await expect(
          fixture.db.pool.query(
            "UPDATE agent_provider_settings SET default_effort='High' WHERE provider='claude'",
          ),
        ).rejects.toMatchObject({ code: '23514' })
      } finally {
        await fixture.dispose()
      }
    })
  })

  describe('saved step instructions', () => {
    // One code point, two UTF-16 units.
    const ASTRAL = '\u{1F50C}'

    test('each step’s instructions save with the revision check, within 1,000 characters', async () => {
      const fixture = await processingFixture()
      try {
        const first = await saveInstructions(fixture, { research: RESEARCH_A, images: IMAGES })
        assert.ok(!('replayed' in first))
        assert.deepEqual(first.stage_instructions, { research: RESEARCH_A, images: IMAGES })
        assert.deepEqual(
          (await readAgentSettings(fixture.api.pool, fixture.config)).stage_instructions,
          {
            research: RESEARCH_A,
            images: IMAGES,
          },
        )
        // 1,000 characters fit, whatever their UTF-16 length.
        const full = await saveInstructions(fixture, { examine: ASTRAL.repeat(1000) })
        assert.ok(!('replayed' in full))
        assert.strictEqual(full.stage_instructions.examine, ASTRAL.repeat(1000))
        const saved = await currentRevision(fixture)
        for (const [refused, code] of [
          [{ research: 'x'.repeat(1001) }, 'invalid_agent_settings'],
          [{ research: `${ASTRAL.repeat(1000)}x` }, 'invalid_agent_settings'],
          [{ research: 'Datasheet\u0000first' }, 'invalid_agent_settings'],
          [{ inventory: 'Count the reels.' }, 'invalid_contract'],
          [{ research: '' }, 'invalid_contract'],
        ] as const) {
          await expect(
            saveAgentSettings(
              fixture.api.pool,
              fixture.config,
              withInstructions(saved, refused as AgentSettingsUpdateDto['stage_instructions']),
            ),
            JSON.stringify(refused).slice(0, 40),
          ).rejects.toMatchObject({ message: code })
        }
        assert.strictEqual(await currentRevision(fixture), saved)
        // An empty box is saved as no key: the step has no instructions.
        const cleared = await saveInstructions(fixture, {})
        assert.ok(!('replayed' in cleared))
        assert.deepEqual(cleared.stage_instructions, {})
      } finally {
        await fixture.dispose()
      }
    })
  })
})
