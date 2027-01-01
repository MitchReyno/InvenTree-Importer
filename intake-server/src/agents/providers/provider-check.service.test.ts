import { assert, describe, expect, test } from 'vitest'
import type { CredentialCommandContext } from '#/agents/credentials/credential-commands.service.ts'
import type { CredentialKind } from '#/agents/credentials/credential-holds.repository.ts'
import type { WorkerCommandAnswer } from '#/agents/credentials/credential-command-channel.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import {
  CLAUDE_KEY,
  CLAUDE_TOKEN,
  CODEX_KEY,
  fakeAgentSettings,
  version,
} from '#test/support/fake-agent-settings.ts'
import { checkProvider } from './provider-check.service.ts'

const CODEX_SIGN_IN = { provider: 'codex', authentication: 'subscription' } as const
const DEADLINE = 10_000
const VERSION = version(1)

/** What the guest answers a check of `kind` with, as `guestCommandAnswer` lets it through. */
const answered = (kind: CredentialKind, change: object = {}) =>
  ({
    provider: kind.provider,
    outcome: kind.authentication === 'api_key' ? 'checked' : 'rechecked',
    version_id: VERSION,
    result: 'accepted',
    ...change,
  }) as WorkerCommandAnswer

/** A paired worker whose credential of `kind` is in use, and what the guest is asked. */
async function world(t: Parameters<typeof useClock>[0], kind: CredentialKind) {
  const time = manualClock()
  useClock(t, time.clock)
  const tokenChecks: unknown[][] = []
  const fake = await fakeAgentSettings({}, [
    // `nextTokenCheck` and `recordTokenCheck`
    { match: "SELECT nextval('agent_token_check_order')", reply: () => [{ sequence: '7' }] },
    {
      match: 'INSERT INTO agent_token_check',
      reply: (values) => {
        tokenChecks.push([...values])
        return []
      },
    },
  ])
  fake.use(kind, VERSION)
  fake.hold(kind, version(2), 'adopted')
  const state = {
    answer: answered(kind) as WorkerCommandAnswer | undefined,
    /** Runs while the guest is being asked. */
    during: () => {},
    profileId: 'shared-vm-agent/4',
  }
  const sent: unknown[][] = []
  const check = () => {
    const context = {
      pool: fake.pool,
      config: { profileId: state.profileId },
      worker: {
        send: async (...given: unknown[]) => {
          sent.push(given)
          state.during()
          return state.answer
        },
      },
    } as unknown as CredentialCommandContext
    const { authentication, provider } = kind
    return checkProvider(context, provider, { authentication, version_id: VERSION }, DEADLINE)
  }
  const asked = () => fake.find('agent_vm_model_catalog', { refresh_requested_at: 'now' })
  return { ...fake, asked, check, sent, state, time, tokenChecks }
}

const unavailable = { code: 'credential_unavailable', statusCode: 503 }
const changed = { code: 'credential_changed', statusCode: 409 }

describe('provider-check.service', () => {
  test('each kind of credential is asked about as what it is, and then its models', async (t) => {
    for (const [kind, asks] of [
      [CLAUDE_KEY, 'key'],
      [CODEX_KEY, 'key'],
      [CLAUDE_TOKEN, 'token'],
      [CODEX_SIGN_IN, 'signin'],
    ] as const) {
      const { asked, check, sent } = await world(t, kind)

      assert.deepEqual(await check(), { ...kind, version_id: VERSION, result: 'accepted' })
      assert.deepEqual(sent, [
        [
          { provider: kind.provider, action: 'recheck', kind: asks, version_id: VERSION },
          null,
          DEADLINE - 3000,
        ],
      ])
      assert.lengthOf(asked(), 1)
    }
  })

  test('only a Claude token’s check is recorded, in the order the checks were asked for', async (t) => {
    const token = await world(t, CLAUDE_TOKEN)
    token.state.answer = answered(CLAUDE_TOKEN, { result: 'refused' })
    await token.check()
    assert.deepEqual(token.tokenChecks, [[VERSION, '7', 'refused']])

    for (const kind of [CLAUDE_KEY, CODEX_SIGN_IN]) {
      const other = await world(t, kind)
      await other.check()
      assert.deepEqual(other.tokenChecks, [])
    }
  })

  test('a version no longer in use is not asked about', async (t) => {
    const { check, find, sent } = await world(t, CLAUDE_KEY)
    find('agent_credential_in_use', {})[0]!.version_id = version(2)

    await expect(check()).rejects.toMatchObject(changed)
    assert.deepEqual(sent, [])
  })

  test('a version replaced while the guest was asked has nothing recorded', async (t) => {
    const { asked, check, find, state, tokenChecks } = await world(t, CLAUDE_TOKEN)
    state.during = () => {
      find('agent_credential_in_use', {})[0]!.version_id = version(2)
    }

    await expect(check()).rejects.toMatchObject(changed)
    assert.deepEqual([tokenChecks, asked()], [[], []])
  })

  test('an answer about something else is no answer', async (t) => {
    for (const change of [
      { provider: 'codex' },
      { version_id: version(2) },
      { outcome: 'rechecked' },
    ]) {
      const { asked, check, state } = await world(t, CLAUDE_KEY)
      state.answer = answered(CLAUDE_KEY, change)

      await expect(check(), JSON.stringify(change)).rejects.toMatchObject(unavailable)
      assert.lengthOf(asked(), 0)
    }
  })

  test('a guest that is busy, too old or silent is said to be so', async (t) => {
    const { check, state } = await world(t, CLAUDE_KEY)

    state.answer = undefined
    await expect(check()).rejects.toMatchObject(unavailable)
    state.answer = { provider: 'claude', outcome: 'busy' }
    await expect(check()).rejects.toMatchObject({ code: 'credential_busy', statusCode: 409 })
    state.answer = { provider: 'claude', outcome: 'guest_outdated' }
    await expect(check()).rejects.toMatchObject({ code: 'credential_guest_outdated' })
  })

  test('with too little time left to keep the answer, the guest is not asked', async (t) => {
    const { check, sent, time } = await world(t, CLAUDE_KEY)
    time.advance(DEADLINE - 3000)

    await expect(check()).rejects.toMatchObject(unavailable)
    assert.deepEqual(sent, [])
  })

  test('a deployment without a VM has none to ask', async (t) => {
    const { check, queries, state } = await world(t, CLAUDE_KEY)
    state.profileId = 'claude-agent/1'

    await expect(check()).rejects.toMatchObject({ code: 'credential_not_configured' })
    assert.lengthOf(queries, 0)
  })
})
