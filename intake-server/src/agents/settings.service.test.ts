import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  CLAUDE_TOKEN,
  CODEX_KEY,
  fakeAgentSettings,
  version,
} from '#test/support/fake-agent-settings.ts'
import {
  agentSettingsRevision,
  lotsPerSession,
  readAgentSettings,
  saveAgentSettings,
  stepInstructionsFor,
  unsavedAgentSettings,
} from './settings.service.ts'

type Save = Parameters<typeof saveAgentSettings>[2]

const CLAUDE = { provider: 'claude', authentication: 'subscription', model: 'sonnet' } as const
const CODEX = { provider: 'codex', authentication: 'api_key', model: 'gpt-6' } as const

/** A save over `revision` with Claude on, changed by `change`. */
const saveOver = (revision: number, change: Partial<Save> = {}): Save => ({
  ...singleProvider({ expected_revision: String(revision), selection: CLAUDE }),
  ...change,
})

async function world() {
  const fake = await fakeAgentSettings()
  const { binding, find, pool } = fake
  const save = (input: Save) => saveAgentSettings(pool, binding, input)
  const settings = () => find('agent_settings', {})[0]!
  return { ...fake, save, settings, read: () => readAgentSettings(pool, binding) }
}

const refusedWith = (code: string, statusCode: number) => ({ code, statusCode })

describe('settings.service', () => {
  describe('reading', () => {
    test('before any save, both providers are off and every step is on Default', async () => {
      const { binding, pool, read } = await world()

      const settings = await read()

      assert.deepEqual(settings, unsavedAgentSettings())
      assert.strictEqual(settings.revision, '0')
      assert.isFalse(settings.providers.claude.enabled || settings.providers.codex.enabled)
      assert.strictEqual(await agentSettingsRevision(pool, binding), '0')
    })

    test('unsaved settings are the caller’s own to change', () => {
      const first = unsavedAgentSettings()
      first.important_fields.push('condition')
      first.lots_per_session.research = 1

      assert.notInclude(unsavedAgentSettings().important_fields, 'condition')
      assert.notStrictEqual(unsavedAgentSettings().lots_per_session.research, 1)
    })

    test('a read under lock waits for a save, then reads in its own statement', async () => {
      const { binding, pool, queries, save } = await world()
      await save(saveOver(0))
      const from = queries.length

      await readAgentSettings(pool, binding, true)

      const texts = queries.slice(from).map(({ text }) => text)
      assert.lengthOf(texts, 2)
      assert.match(texts[0]!, /for share$/)
      assert.notMatch(texts[1]!, /for share/)
    })

    test('a step has its saved instructions, and Inventory takes none', () => {
      const settings = unsavedAgentSettings()
      settings.stage_instructions = { research: 'Prefer the maker’s site.' }

      assert.strictEqual(stepInstructionsFor(settings, 'research'), 'Prefer the maker’s site.')
      assert.isUndefined(stepInstructionsFor(settings, 'images'))
      assert.isUndefined(stepInstructionsFor(settings, 'inventory'))
      assert.strictEqual(lotsPerSession(settings, 'images'), 8)
    })
  })

  describe('saving', () => {
    test('a save is read back whole, under the next revision', async () => {
      const { binding, pool, read, save } = await world()
      const input = saveOver(0, {
        stage_selections: { research: { provider: 'claude', model: 'opus', effort: 'high' } },
        stage_instructions: { images: 'Crop tightly.' },
        lots_per_session: { research: 2, images: 3 },
        new_batch_instructions: 'From the estate sale.',
        part_description_style: 'Terse.',
        auto_tags_default: true,
        low_confidence: 'holding',
        important_fields: ['condition'],
        web: { public_pages: false, prefer_datasheets: false },
      })
      input.providers.claude.default_effort = 'low'

      const saved = await save(input)

      const { expected_revision: _over, page_save: _page, save_id: _id, ...fields } = input
      assert.deepEqual(saved, { ...fields, revision: '1' } as typeof saved)
      assert.deepEqual(await read(), saved)
      assert.strictEqual(await agentSettingsRevision(pool, binding), '1')
    })

    test('a later save replaces the settings, and each provider’s own', async () => {
      const { find, read, save } = await world()
      const first = saveOver(0)
      first.providers.claude.default_effort = 'low'
      await save(first)

      await save({ ...singleProvider({ expected_revision: '1', selection: CODEX }) })

      const { default_provider, providers, revision } = await read()
      assert.deepEqual([default_provider, revision], ['codex', '2'])
      assert.isTrue(providers.codex.enabled)
      assert.isFalse(providers.claude.enabled)
      assert.notProperty(providers.claude, 'default_effort')
      assert.lengthOf(find('agent_provider_settings', {}), 2)
    })

    test('the columns from before two providers follow the default provider', async () => {
      const { save, settings } = await world()
      const legacy = () => {
        const { authentication, model, provider } = settings()
        return { authentication, model, provider }
      }

      await save(singleProvider({ expected_revision: '0', selection: CODEX }))
      assert.deepEqual(legacy(), { ...CODEX })
      await save(saveOver(1))
      assert.deepEqual(legacy(), { ...CLAUDE })
    })

    test('a save over a revision that has moved on applies nothing', async () => {
      const { find, save, settings } = await world()
      await save(saveOver(0))

      for (const revision of [0, 2]) {
        await expect(save(saveOver(revision))).rejects.toMatchObject(
          refusedWith('revision_conflict', 412),
        )
      }
      assert.strictEqual(String(settings().revision), '1')
      assert.lengthOf(find('agent_settings_save_receipt', {}), 1)
    })

    test('a page with a problem is refused before anything is written', async () => {
      const { find, save } = await world()
      const input = saveOver(0, { default_provider: 'codex' })

      await expect(save(input)).rejects.toMatchObject({
        ...refusedWith('invalid_agent_settings', 422),
        problems: [{ field: 'default_provider', code: 'provider_off' }],
      })
      assert.lengthOf(find('agent_settings', {}), 0)
    })

    test('a save takes the credentials it names into use', async () => {
      const { find, hold, save } = await world()
      hold(CLAUDE_TOKEN, version(1))

      await save(
        saveOver(0, { credentials: { claude: { subscription: { hold_id: version(1) } } } }),
      )

      assert.deepEqual(find('agent_credential_in_use', {}), [
        { ...CLAUDE_TOKEN, version_id: version(1) },
      ])
    })
  })

  describe('sending a save again', () => {
    test('the same save is answered with its receipt, however far the settings have moved', async () => {
      const { save, settings } = await world()
      const input = saveOver(0)
      await save(input)
      await save(saveOver(1))

      assert.deepEqual(await save(input), {
        save_id: input.save_id,
        revision: '1',
        replayed: true,
      })
      assert.strictEqual(String(settings().revision), '2')
    })

    test('a replay does not take its credential into use again', async () => {
      const { find, hold, save } = await world()
      hold(CODEX_KEY, version(1))
      const input = {
        ...singleProvider({ expected_revision: '0', selection: CODEX }),
        credentials: { codex: { api_key: { hold_id: version(1) } } },
      }
      await save(input)
      hold(CODEX_KEY, version(2))
      await save({
        ...singleProvider({ expected_revision: '1', selection: CODEX }),
        credentials: { codex: { api_key: { hold_id: version(2) } } },
      })

      assert.deepInclude(await save(input), { replayed: true })
      assert.strictEqual(find('agent_credential_in_use', {})[0]!.version_id, version(2))
    })

    test('its ID is refused for other fields, another revision or another operator', async () => {
      const { binding, pool, save } = await world()
      const input = saveOver(0)
      await save(input)
      const mismatch = refusedWith('save_receipt_mismatch', 409)

      await expect(save({ ...input, auto_tags_default: true })).rejects.toMatchObject(mismatch)
      await expect(save({ ...input, expected_revision: '1' })).rejects.toMatchObject(mismatch)
      for (const key of ['actorId', 'targetId', 'targetContextId'] as const) {
        const other = { ...binding, [key]: testId('9', 9) }
        await expect(saveAgentSettings(pool, other, input)).rejects.toMatchObject(mismatch)
      }
    })

    test('an ID taken in another scope while this one saved is refused', async () => {
      const taken = await fakeAgentSettings({}, [
        // `insertSaveReceipt` finding the ID written since it was looked for
        { match: /^insert into "agent_settings_save_receipt"/, reply: () => [] },
      ])

      await expect(saveAgentSettings(taken.pool, taken.binding, saveOver(0))).rejects.toMatchObject(
        refusedWith('save_receipt_mismatch', 409),
      )
    })

    test('once its receipt could be gone, its outcome is unknown rather than a conflict', async () => {
      const { find, save, settings } = await world()
      const old = saveOver(0)
      await save(old)
      await save(saveOver(1))
      find('agent_settings_save_receipt', { save_id: old.save_id })[0]!.aged = true

      await save(saveOver(2))
      assert.strictEqual(String(settings().receipts_pruned_through), '1')
      await expect(save(old)).rejects.toMatchObject(refusedWith('save_outcome_unknown', 409))
      await expect(save(saveOver(1))).rejects.toMatchObject(refusedWith('revision_conflict', 412))
    })

    test('only the newest 200 receipts are kept', async () => {
      const { find, save, settings } = await world()
      await save(saveOver(0))
      await save(saveOver(1))
      // The 199 saves since, but for their receipts
      settings().revision = '200'

      await save(saveOver(200))

      assert.deepEqual(
        find('agent_settings_save_receipt', {}).map(({ revision }) => String(revision)),
        ['2', '201'],
      )
      assert.strictEqual(String(settings().receipts_pruned_through), '1')
    })
  })
})
