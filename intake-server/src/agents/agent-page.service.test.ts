import type { AgentSettingsUpdateDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import type { CredentialKind } from '#/agents/credentials/credential-holds.repository.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  CLAUDE_KEY,
  CLAUDE_TOKEN,
  CODEX_KEY,
  fakeAgentSettings,
  version,
} from '#test/support/fake-agent-settings.ts'
import { applyCredentialChanges, pageFacts, validatePage } from './agent-page.service.ts'

/** A page with `kind` on as the default, making `credentials`' changes. */
const page = (
  kind: CredentialKind,
  credentials?: AgentSettingsUpdateDto['credentials'],
): AgentSettingsUpdateDto => ({
  ...singleProvider({
    expected_revision: '0',
    selection: { ...kind, model: kind.provider === 'claude' ? 'sonnet' : 'gpt-6' },
  }),
  ...(credentials && { credentials }),
})

/** Checks a page and applies its credential changes, as a save does. */
async function world() {
  const fake = await fakeAgentSettings()
  const { client, find } = fake
  const apply = async (input: AgentSettingsUpdateDto) => {
    await applyCredentialChanges(client, input, await validatePage(client, input))
  }
  const stateOf = (id: string) => find('agent_credential_hold', { version_id: id })[0]!.state
  const used = () => find('agent_credential_in_use', {}).map(({ version_id }) => version_id)
  return { ...fake, apply, stateOf, used }
}

const problems = (...found: { field: string; code: string }[]) => ({
  code: 'invalid_agent_settings',
  statusCode: 422,
  problems: found,
})

describe('agent-page.service', () => {
  describe('what a page may rely on', () => {
    test('a credential is present, missing, or not yet known', () => {
      const { presence } = pageFacts(
        [
          { ...CLAUDE_KEY, version_id: version(1), selected: true },
          { ...CLAUDE_TOKEN, version_id: null, selected: false },
        ],
        [],
      )

      assert.strictEqual(presence('claude', 'api_key'), 'present')
      assert.strictEqual(presence('claude', 'subscription'), 'missing')
      assert.strictEqual(presence('codex', 'api_key'), 'unknown')
    })

    test('without a VM, only the host’s own API keys are known', () => {
      const { presence } = pageFacts(
        [{ ...CLAUDE_TOKEN, version_id: version(1), selected: true }],
        [],
        { claude: true, codex: false },
      )

      assert.strictEqual(presence('claude', 'api_key'), 'present')
      assert.strictEqual(presence('codex', 'api_key'), 'missing')
      assert.strictEqual(presence('claude', 'subscription'), 'unknown')
      assert.strictEqual(pageFacts([], [], {}).presence('claude', 'api_key'), 'unknown')
    })

    test('a hold counts only for its own provider and method, while it is held', () => {
      const row = { ...CLAUDE_KEY, version_id: version(1), state: 'held', expired: false }
      const facts = (change = {}) => pageFacts([], [{ ...row, ...change }])

      assert.strictEqual(facts().hold('claude', 'api_key', version(1)), 'held')
      assert.strictEqual(facts().hold('claude', 'subscription', version(1)), 'invalid')
      assert.strictEqual(facts().hold('codex', 'api_key', version(1)), 'invalid')
      assert.strictEqual(facts().hold('claude', 'api_key', version(2)), 'invalid')
      assert.strictEqual(
        facts({ state: 'released' }).hold('claude', 'api_key', version(1)),
        'invalid',
      )
      assert.strictEqual(facts({ expired: true }).hold('claude', 'api_key', version(1)), 'expired')
    })
  })

  describe('checking a page', () => {
    test('is refused with each problem, by the field it is in', async () => {
      const { apply, hold, observe } = await world()
      observe(CLAUDE_KEY, null)
      hold(CODEX_KEY, version(1)).expired = true

      await expect(
        apply(page(CLAUDE_KEY, { codex: { api_key: { hold_id: version(1) } } })),
      ).rejects.toMatchObject(
        problems(
          { field: 'credentials.claude.api_key', code: 'missing_credential' },
          { field: 'credentials.codex.api_key', code: 'expired_hold' },
        ),
      )
    })

    test('a version in use hides the guest’s own default', async () => {
      const { client, observe, use } = await world()
      observe(CLAUDE_KEY, null)
      await expect(validatePage(client, page(CLAUDE_KEY))).rejects.toMatchObject({
        code: 'invalid_agent_settings',
      })

      use(CLAUDE_KEY, version(1))

      assert.deepEqual(
        (await validatePage(client, page(CLAUDE_KEY))).map(({ version_id }) => version_id),
        [version(1)],
      )
    })
  })

  describe('applying its credentials', () => {
    test('a checked credential replaces the one in use, and its models show at once', async () => {
      const { apply, find, hold, stateOf, tables, use, used } = await world()
      use(CLAUDE_KEY, version(1))
      hold(CLAUDE_KEY, version(2))
      const models = [
        {
          id: 'claude-opus-5',
          name: 'Claude Opus 5',
          older: false,
          default: true,
          efforts: [],
          default_effort: null,
          usable: true,
        },
      ]
      tables.agent_credential_check_list!.push({ ...CLAUDE_KEY, version_id: version(2), models })

      await apply(page(CLAUDE_KEY, { claude: { api_key: { hold_id: version(2) } } }))

      assert.deepEqual(used(), [version(2)])
      assert.deepEqual([stateOf(version(1)), stateOf(version(2))], ['retired', 'adopted'])
      const [listed] = find('agent_vm_model_catalog', { version_id: version(2) })
      assert.deepInclude(listed, { models, refresh_requested_at: 'now' })
    })

    test('removing one leaves none, and asks for no models', async () => {
      const { apply, find, stateOf, use, used } = await world()
      use(CLAUDE_KEY, version(1))

      await apply(page(CLAUDE_TOKEN, { claude: { api_key: { remove: true } } }))

      assert.deepEqual(used(), [null])
      assert.strictEqual(stateOf(version(1)), 'retired')
      assert.lengthOf(find('agent_vm_model_catalog', {}), 0)
    })

    test('the guest’s own default is replaced but never retired', async () => {
      const { apply, hold, observe, queries, used } = await world()
      observe(CODEX_KEY, version(9))
      hold(CODEX_KEY, version(1))

      await apply(page(CODEX_KEY, { codex: { api_key: { hold_id: version(1) } } }))

      assert.deepEqual(used(), [version(1)])
      assert.isFalse(queries.some(({ text }) => text.includes("IN ('adopted', 'retired')")))
    })

    test('one already removed can be replaced', async () => {
      const { apply, hold, use, used } = await world()
      use(CLAUDE_KEY, null)
      hold(CLAUDE_KEY, version(1))

      await apply(page(CLAUDE_KEY, { claude: { api_key: { hold_id: version(1) } } }))

      assert.deepEqual(used(), [version(1)])
    })

    test('a hold that runs out after the check is reported as expired', async () => {
      const { client, hold, used } = await world()
      const held = hold(CLAUDE_KEY, version(1))
      const input = page(CLAUDE_KEY, { claude: { api_key: { hold_id: version(1) } } })
      const previous = await validatePage(client, input)
      held.expired = true

      await expect(applyCredentialChanges(client, input, previous)).rejects.toMatchObject(
        problems({ field: 'credentials.claude.api_key', code: 'expired_hold' }),
      )
      assert.deepEqual(used(), [])
    })

    test('the one in use must still be this database’s to retire', async () => {
      // Clean-up never deletes a version in use: this holds should that change
      const { apply, find, use } = await world()
      use(CLAUDE_KEY, version(1))
      find('agent_credential_hold', {})[0]!.state = 'deleting'

      await expect(
        apply(page(CLAUDE_TOKEN, { claude: { api_key: { remove: true } } })),
      ).rejects.toMatchObject({ code: 'credential_changed', statusCode: 409 })
    })

    test('a page naming no credential changes none', async () => {
      const { apply, stateOf, use, used } = await world()
      use(CLAUDE_KEY, version(1))

      await apply(page(CLAUDE_KEY))

      assert.deepEqual([used(), stateOf(version(1))], [[version(1)], 'adopted'])
    })
  })
})
