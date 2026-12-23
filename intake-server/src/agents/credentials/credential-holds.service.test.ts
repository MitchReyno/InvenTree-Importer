import type { AgentCatalogModelDto, CredentialCheckDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import type { Route } from '@invimport/test-kit/fake-pool'
import { MANUAL_WALL_START, manualClock, useClock } from '#test/support/clocks.ts'
import {
  CLAUDE_KEY,
  CLAUDE_TOKEN,
  CODEX_KEY,
  fakeAgentSettings,
  version,
} from '#test/support/fake-agent-settings.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import type { Tables } from '#test/support/fake-tables.ts'
import type { WorkerCommandAnswer } from './credential-command-channel.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import type { CredentialKind } from './credential-holds.repository.ts'
import {
  checkCredential,
  codexHoldCommand,
  listHolds,
  pollCodexHold,
  releaseCredential,
} from './credential-holds.service.ts'

const CODEX_SIGN_IN = { provider: 'codex', authentication: 'subscription' } as const
const OWNER = testId('0', 1)
const LOGIN = testId('1', 1)
const DEADLINE = 60_000
const HOUR = 3_600_000
const MODELS: AgentCatalogModelDto[] = [
  {
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    older: false,
    default: true,
    efforts: [],
    default_effort: null,
    usable: null,
  },
]
const START = new Date(MANUAL_WALL_START)
const key = (n: number) => testId('4', n)

const TOKEN: CredentialCheckDto = {
  ...CLAUDE_TOKEN,
  idempotency_key: key(1),
  token: 'sk-ant-oat01-synthetic-token',
}
const API_KEY: CredentialCheckDto = {
  ...CODEX_KEY,
  idempotency_key: key(1),
  key: 'sk-synthetic-api-key',
}

/** What the guest answers a check it accepted, by the kind it checked. */
const heldToken = (n = 1, listed = false): WorkerCommandAnswer => ({
  provider: 'claude',
  outcome: 'held',
  version_id: version(n),
  checked: 'provider',
  model_count: 1,
  listed,
})
/** A sign-in cancelled, with the guest's own default, which is none. */
const SIGNED_OUT = {
  provider: 'codex',
  outcome: 'disconnected',
  default: { version_id: null, epoch: 'e'.repeat(32), generation: 1 },
} as unknown as WorkerCommandAnswer
const heldKey = (n = 1): WorkerCommandAnswer => ({
  provider: 'codex',
  kind: 'key',
  outcome: 'held',
  version_id: version(n),
  checked_at: START.toISOString(),
  checked: 'provider',
  model_count: 1,
  listed: false,
})

/** An operator's paired guest, and the credentials this database holds in it for an hour. */
async function world(t: Parameters<typeof useClock>[0]) {
  const time = manualClock()
  useClock(t, time.clock)
  const tables: Tables = {
    agent_credential_hold: [],
    agent_credential_check_list: [],
    idempotency_record: [],
  }
  const live = () =>
    tables.agent_credential_hold!.filter(
      (row) => row.state === 'held' && Number(row.expires_at) > time.clock.wallNow().getTime(),
    )
  const routes: Route[] = [
    // `credentialOwnerId`
    { match: 'SELECT owner_id::text AS owner_id', reply: () => [{ owner_id: OWNER }] },
    // `activeHolds`, which joins each version's checked list
    {
      match: 'SELECT h.version_id AS hold_id',
      reply: () =>
        live().map(({ state: _state, version_id, ...row }) => ({
          ...row,
          hold_id: version_id,
          models: fake.find('agent_credential_check_list', { version_id })[0]?.models ?? null,
        })),
    },
    // `insertHold`
    {
      match: 'INSERT INTO agent_credential_hold',
      reply: ([id, provider, authentication, checked, expires, how, model_count, state]) => {
        if (fake.find('agent_credential_hold', { version_id: id }).length) {
          throw new Error('duplicate key value violates unique constraint')
        }
        tables.agent_credential_hold!.push({
          version_id: id,
          provider,
          authentication,
          checked_at: new Date(String(checked)),
          expires_at: new Date(String(expires)),
          checked: how,
          model_count,
          state,
        })
        return []
      },
    },
    // `releaseLiveHold`
    {
      match: 'UPDATE agent_credential_hold SET state=$2',
      reply: ([id, state]) => {
        const found = live().filter((row) => row.version_id === id)
        found.forEach((row) => Object.assign(row, { state }))
        return { rows: [], rowCount: found.length }
      },
    },
    // `recordedHold`
    {
      match: 'SELECT state FROM agent_credential_hold WHERE version_id=$1',
      reply: ([id]) => fake.find('agent_credential_hold', { version_id: id }),
    },
    // `checkList`
    {
      match: 'SELECT models FROM agent_credential_check_list',
      reply: ([id]) => fake.find('agent_credential_check_list', { version_id: id }),
    },
  ]
  const fake = await fakeAgentSettings(tables, routes)
  const state = {
    answer: heldToken() as WorkerCommandAnswer | undefined,
    /** Runs while the guest is being asked. */
    during: () => {},
    lockHeld: true,
  }
  const sent: { command: Record<string, unknown>; key: unknown; budget: unknown }[] = []
  const context = {
    pool: fake.pool,
    config: {
      ...FAKE_BINDING,
      profileId: 'shared-vm-agent/4',
      channelSecret: 'c'.repeat(32),
    },
    worker: {
      send: async (command: Record<string, unknown>, key: unknown, budget: unknown) => {
        sent.push({ command, key, budget })
        state.during()
        return state.answer
      },
    },
    locks: {
      hold: (_scope: unknown, work: (held: () => boolean) => Promise<unknown>) =>
        work(() => state.lockHeld),
    },
  } as unknown as CredentialCommandContext
  /** Holds `count` more checked versions of `kind`, from the `from`th. */
  const holding = (kind: CredentialKind, count: number, from = 10) => {
    for (let n = from; n < from + count; n += 1) {
      tables.agent_credential_hold!.push({
        ...kind,
        version_id: version(n),
        checked_at: START,
        expires_at: new Date(START.getTime() + HOUR),
        checked: 'provider',
        model_count: null,
        state: 'held',
      })
    }
  }
  const rows = () => tables.agent_credential_hold!
  return { ...fake, context, holding, rows, sent, state, tables, time }
}

const refused = (code: string, statusCode: number) => ({ code, statusCode })
const unavailable = refused('credential_unavailable', 503)
const unknown = refused('credential_outcome_unknown', 503)

describe('credential-holds.service', () => {
  describe('checking a credential', () => {
    test('one the guest accepts is held for an hour, with the models it listed', async (t) => {
      const { context, rows, sent, state, tables } = await world(t)
      tables.agent_credential_check_list!.push({ version_id: version(1), models: MODELS })
      state.answer = heldToken(1, true)

      const hold = await checkCredential(context, TOKEN, DEADLINE)

      assert.deepEqual(hold, {
        ...CLAUDE_TOKEN,
        hold_id: version(1),
        model_count: 1,
        models: MODELS,
        checked: 'provider',
        checked_at: START.toISOString(),
        expires_at: new Date(START.getTime() + HOUR).toISOString(),
      })
      assert.lengthOf(rows(), 1)
      assert.deepEqual(sent, [
        {
          command: {
            provider: 'claude',
            kind: 'token',
            action: 'check',
            token: 'sk-ant-oat01-synthetic-token',
            owner_id: OWNER,
          },
          key: key(1),
          budget: DEADLINE - 3000,
        },
      ])
    })

    test('an API key is asked about as a key, and a list not kept is not looked for', async (t) => {
      const { context, queries, sent, state } = await world(t)
      state.answer = heldKey()

      assert.isNull((await checkCredential(context, API_KEY, DEADLINE)).models)

      assert.deepInclude(sent[0]!.command, { kind: 'key', key: 'sk-synthetic-api-key' })
      assert.isFalse(queries.some(({ text }) => text.startsWith('SELECT models')))
    })

    test('sent again, it is answered without the guest; its key is no other secret’s', async (t) => {
      const { context, rows, sent } = await world(t)
      const hold = await checkCredential(context, TOKEN, DEADLINE)

      assert.deepEqual(await checkCredential(context, TOKEN, DEADLINE), hold)
      await expect(
        checkCredential(context, { ...TOKEN, token: 'sk-ant-oat01-another-token' }, DEADLINE),
      ).rejects.toMatchObject(refused('payload_conflict', 409))
      assert.deepEqual([sent.length, rows().length], [1, 1])
    })

    test('the secret itself is never written', async (t) => {
      const { context, queries } = await world(t)
      await checkCredential(context, TOKEN, DEADLINE)

      const written = JSON.stringify(
        queries.map(({ values }) => values.map((value) => String(value))),
      )
      assert.notInclude(written, 'synthetic-token')
    })

    test('four of a kind may be held, and other kinds and expired ones do not count', async (t) => {
      const { context, holding, sent, state, time } = await world(t)
      holding(CLAUDE_TOKEN, 3)
      holding(CLAUDE_KEY, 4, 20)
      await checkCredential(context, TOKEN, DEADLINE)

      const fifth = { ...TOKEN, idempotency_key: key(2) }
      await expect(checkCredential(context, fifth, DEADLINE)).rejects.toMatchObject(
        refused('credential_hold_limit', 409),
      )
      assert.lengthOf(sent, 1)

      time.advance(HOUR)
      state.answer = heldToken(2)
      await checkCredential(context, fifth, HOUR + DEADLINE)
    })

    test('a check that fills the last place meanwhile keeps it', async (t) => {
      const { context, holding, rows, state } = await world(t)
      holding(CLAUDE_TOKEN, 3)
      state.during = () => holding(CLAUDE_TOKEN, 1, 20)

      await expect(checkCredential(context, TOKEN, DEADLINE)).rejects.toMatchObject(
        refused('credential_hold_limit', 409),
      )
      assert.lengthOf(rows(), 4)
    })

    test('what the guest refuses, or answers of another kind, is not held', async (t) => {
      for (const [answer, error] of [
        [{ provider: 'claude', outcome: 'refused' }, refused('credential_refused', 422)],
        [
          { provider: 'claude', outcome: 'version_limit' },
          refused('credential_version_limit', 409),
        ],
        [{ provider: 'claude', outcome: 'busy' }, refused('credential_busy', 409)],
        [{ ...heldToken(), kind: 'key' }, unavailable],
        [{ ...heldToken(), provider: 'codex' }, unavailable],
        [undefined, unknown],
      ] as const) {
        const { context, rows, state } = await world(t)
        state.answer = answer as WorkerCommandAnswer | undefined

        await expect(
          checkCredential(context, TOKEN, DEADLINE),
          JSON.stringify(answer),
        ).rejects.toMatchObject(error)
        assert.lengthOf(rows(), 0)
      }
    })

    test('once its lock is lost, the guest is not asked', async (t) => {
      const { context, sent, state } = await world(t)
      state.lockHeld = false

      await expect(checkCredential(context, TOKEN, DEADLINE)).rejects.toMatchObject(unavailable)
      assert.lengthOf(sent, 0)
    })
  })

  describe('what is held', () => {
    test('is listed until it expires or is released', async (t) => {
      const { context, holding, time } = await world(t)
      holding(CLAUDE_TOKEN, 2)
      const ids = async (deadline = DEADLINE) =>
        (await listHolds(context, deadline)).holds.map(({ hold_id }) => hold_id)
      const release = { idempotency_key: key(3), hold_id: version(10) }

      assert.deepEqual(await ids(), [version(10), version(11)])
      const released = { hold_id: version(10), released: true }
      assert.deepEqual(await releaseCredential(context, release, DEADLINE), released)
      assert.deepEqual(await ids(), [version(11)])
      assert.deepEqual(await releaseCredential(context, release, DEADLINE), released, 'again')

      await expect(
        releaseCredential(context, { ...release, idempotency_key: key(4) }, DEADLINE),
      ).rejects.toMatchObject(refused('credential_hold_unavailable', 409))
      time.advance(HOUR)
      assert.deepEqual(await ids(HOUR + DEADLINE), [])
    })

    test('a deployment without a VM, or a channel to it, holds none', async (t) => {
      const { context, queries } = await world(t)
      for (const change of [{ profileId: 'claude-agent/1' }, { channelSecret: '' }]) {
        const other = { ...context, config: { ...context.config, ...change } }
        await expect(listHolds(other as CredentialCommandContext, DEADLINE)).rejects.toMatchObject(
          refused('credential_not_configured', 503),
        )
      }
      assert.lengthOf(queries, 0)
    })
  })

  describe('a ChatGPT sign-in', () => {
    const pending = {
      provider: 'codex',
      outcome: 'pending',
      login_id: LOGIN,
      verification_url: 'https://auth.example.com/device',
      user_code: 'ABCD-EFGH',
    } as WorkerCommandAnswer
    const poll = { idempotency_key: key(5), login_id: LOGIN }
    const signedIn = { provider: 'codex', outcome: 'held', version_id: version(1) } as const

    test('starts for this database, and its answer keeps no code', async (t) => {
      const { context, sent, state } = await world(t)
      state.answer = pending
      const start = { action: 'start', idempotency_key: key(5) } as const

      const result = await codexHoldCommand(context, start, DEADLINE)

      assert.deepEqual(result, {
        state: 'pending',
        login_id: LOGIN,
        verification_url: 'https://auth.example.com/device',
      })
      assert.deepEqual(sent[0]!.command, {
        provider: 'codex',
        action: 'start_sign_in_hold',
        owner_id: OWNER,
      })
      assert.deepEqual(await codexHoldCommand(context, start, DEADLINE), result)
      assert.lengthOf(sent, 1)
    })

    test('does not start with four held, though one under way can be cancelled', async (t) => {
      const { context, holding, sent, state } = await world(t)
      holding(CODEX_SIGN_IN, 4)
      state.answer = SIGNED_OUT

      await expect(
        codexHoldCommand(context, { action: 'start', idempotency_key: key(5) }, DEADLINE),
      ).rejects.toMatchObject(refused('credential_hold_limit', 409))
      assert.deepEqual(
        await codexHoldCommand(
          context,
          { action: 'cancel', idempotency_key: key(6), login_id: LOGIN },
          DEADLINE,
        ),
        { state: 'disconnected', login_id: LOGIN },
      )
      assert.deepEqual(sent[0]!.command, {
        provider: 'codex',
        action: 'cancel_sign_in_hold',
        login_id: LOGIN,
        owner_id: OWNER,
      })
    })

    test('while pending, a poll has the code to enter, for that sign-in only', async (t) => {
      const { context, state } = await world(t)
      state.answer = pending

      const {
        provider: _provider,
        outcome: _outcome,
        ...shown
      } = pending as unknown as Record<string, unknown>
      assert.deepEqual(await pollCodexHold(context, poll, DEADLINE), {
        state: 'pending',
        ...shown,
      } as never)
      await expect(
        pollCodexHold(context, { ...poll, login_id: testId('1', 2) }, DEADLINE),
      ).rejects.toMatchObject(unavailable)
    })

    test('once signed in it is held, and a later poll does not extend it', async (t) => {
      const { context, rows, state, time } = await world(t)
      state.answer = signedIn

      const first = await pollCodexHold(context, poll, DEADLINE)
      time.advance(1000)

      assert.deepEqual(await pollCodexHold(context, poll, DEADLINE), first)
      assert.lengthOf(rows(), 1)
      assert.deepInclude(rows()[0], { ...CODEX_SIGN_IN, checked: 'provider', state: 'held' })
    })

    test('a late poll does not bring back one released, or go past four', async (t) => {
      const { context, holding, rows, state } = await world(t)
      state.answer = signedIn
      await pollCodexHold(context, poll, DEADLINE)
      rows()[0]!.state = 'released'
      await expect(pollCodexHold(context, poll, DEADLINE)).rejects.toMatchObject(
        refused('credential_hold_unavailable', 409),
      )

      holding(CODEX_SIGN_IN, 4)
      state.answer = { ...signedIn, version_id: version(2) }
      await expect(pollCodexHold(context, poll, DEADLINE)).rejects.toMatchObject(
        refused('credential_hold_limit', 409),
      )
    })

    test('says when it ended, and does not guess at any other answer', async (t) => {
      const { context, state } = await world(t)
      for (const [outcome, shown] of [
        [{ provider: 'codex', outcome: 'expired' }, 'disconnected'],
        [SIGNED_OUT, 'disconnected'],
        [{ provider: 'codex', outcome: 'denied' }, 'denied'],
      ] as const) {
        state.answer = outcome
        assert.deepEqual(await pollCodexHold(context, poll, DEADLINE), { state: shown })
      }

      const limited = { provider: 'codex', outcome: 'version_limit' } as const
      for (const answer of [undefined, heldToken(), heldKey(), limited]) {
        state.answer = answer
        await expect(pollCodexHold(context, poll, DEADLINE)).rejects.toMatchObject(unavailable)
      }
    })
  })
})
