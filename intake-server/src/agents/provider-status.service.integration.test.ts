import { singleProvider } from '#test/support/agent-settings.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { readReadiness } from './agent-readiness.service.ts'
import { observeDefault } from './credentials/credential-default.service.ts'
import { saveAgentSettings } from './settings.service.ts'
import type { PoolClient } from 'pg'
import { assert, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  validate,
  type ProviderSignInFailuresDto,
  type ProviderStatusDto,
} from '@invimport/contracts'
import { type Own, ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { NativeSessionError, type ProviderErrorDto } from './failures/failure-model.ts'
import {
  requestProviderStatus,
  serveProviderStatusRequests,
  type DisplayProviderStatuses,
  STATUS_REPLY_CHANNEL,
  STATUS_REQUEST_CHANNEL,
} from './providers/provider-status-channel.ts'
import { readProviderStatus, workerStatusSource } from './providers/provider-status.service.ts'
import { freePort } from '@invimport/test-kit/io'
import { laneOffer, rawGuest } from '#test/support/vm-lanes.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { startSessionBridge, type BridgeProviderStatuses } from '#/agents/shared-vm/coordinator.ts'
import { lastSignInFailures } from './failures/sign-in-failures.service.ts'

useSystemClock()

describe('provider-status', () => {
  test('key status reports only the chosen version, even when it changes during the read', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1', autoStart: false })
    testCleanup(t).after(() => fixture.dispose())
    const version_id = 'a'.repeat(32)
    const replacement = 'b'.repeat(32)
    const select = async (id: string) => {
      await fixture.db.pool.query(
        "INSERT INTO agent_credential_hold(version_id,provider,authentication,checked_at,expires_at,checked,state) VALUES ($1,'claude','api_key',now(),now()+interval '1 hour','provider','held')",
        [id],
      )
      const selection = { provider: 'claude', authentication: 'api_key', model: 'sonnet' } as const
      const page = singleProvider({ expected_revision: id === version_id ? '0' : '1', selection })
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...page,
        page_save: 1,
        credentials: { claude: { api_key: { hold_id: id } } },
      })
    }
    await select(version_id)
    let rotate = false
    const read = () =>
      readProviderStatus(
        fixture.api.pool,
        fixture.config,
        async () => ({ statuses: undefined, readAt: new Date() }),
        {
          worker: {
            async send(command) {
              assert.deepEqual(command, {
                provider: 'claude',
                kind: 'key',
                action: 'status',
                version_id,
              })
              if (rotate) await select(replacement)
              // shared-vm/credentials/api-key.ts reads the last result for the requested version without checking again.
              return {
                provider: 'claude',
                kind: 'key',
                outcome: 'checked',
                version_id,
                result: 'refused',
                checked_at: checkedAt,
                saved_at: checkedAt,
              }
            },
          },
        },
      )
    const status = await read()
    assert.deepEqual(status.credentials?.claude.api_key, {
      version_id,
      state: 'refused',
      checked_at: checkedAt,
      saved_at: checkedAt,
    })
    // The first save made revision 1: the answer says which settings its credentials describe.
    assert.equal(status.credentials?.settings_revision, '1')
    rotate = true
    const rotated = await read()
    assert.deepEqual(rotated.credentials?.claude.api_key, {
      version_id: replacement,
      state: 'unknown',
      checked_at: null,
      saved_at: null,
    })
    // The save that landed during the read is in both: its credential and its revision.
    assert.equal(rotated.credentials?.settings_revision, '2')
    // shared-vm/credentials/api-key.ts returns missing when a reset has lost the selected version.
    const missing = await readReadiness(
      fixture.api.pool,
      fixture.config,
      async () => ({ statuses: undefined, readAt: new Date() }),
      {
        async send(command) {
          assert.deepEqual(command, {
            provider: 'claude',
            kind: 'key',
            action: 'status',
            version_id: replacement,
          })
          return {
            provider: 'claude',
            kind: 'key',
            outcome: 'checked',
            version_id: replacement,
            result: 'missing',
            checked_at: null,
            saved_at: null,
          }
        },
      },
    )
    assert.deepEqual(missing, {
      state: 'no_provider_can_run',
      reasons: { claude: 'missing', codex: 'off' },
    })
  })

  const checkedAt = '2026-11-24T00:10:58.000Z'
  const statuses: BridgeProviderStatuses = {
    claude: {
      state: 'saved',
      saved_at: '2026-11-23T22:00:00.000Z',
      checked_at: checkedAt,
    },
    codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
  }

  type Fixture = Awaited<ReturnType<typeof processingFixture>>
  type Capture = Awaited<ReturnType<Fixture['seedCapture']>>
  type Selection = { provider: 'claude' | 'codex'; authentication: 'subscription' | 'api_key' }

  /** What the worker sends the API. */
  const display: DisplayProviderStatuses = {
    claude: { state: 'saved', saved_at: '2026-11-23T22:00:00.000Z', checked_at: checkedAt },
    codex: { state: 'signed_in', checked_at: checkedAt, refreshing: false },
  }

  /** Listens on `channel` as another database role would, keeping every payload seen. */
  async function eavesdrop(fixture: Fixture, channel: string) {
    const client = await fixture.db.pool.connect()
    const payloads: string[] = []
    client.on('notification', (message) => payloads.push(message.payload ?? ''))
    await client.query(`LISTEN ${channel}`)
    return {
      payloads,
      async close() {
        await client.query(`UNLISTEN ${channel}`).catch(() => {})
        client.release()
      },
    }
  }

  const bodyOf = (payload: string) => JSON.parse(payload.slice(65)) as { id: string }

  async function waitUntil(check: () => boolean, what: string) {
    for (let i = 0; i < 200 && !check(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(check(), 'timed out waiting for ' + what)
  }

  test('the signed status channel preserves version IDs and host presence, and adds nothing', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2', autoStart: false })
    own(() => fixture.dispose())
    const version = 'a'.repeat(32)
    // session-worker-main reports only presence on the host. The VM coordinator names the requested version.
    let host = true
    const worker = serveProviderStatusRequests(fixture.runner.pool, fixture.config, async () =>
      host
        ? {
            claude: { state: 'unknown', reason: 'not_configured' },
            codex: { state: 'unknown', reason: 'not_configured' },
            hostKeys: { claude: false, codex: true },
          }
        : {
            claude: {
              state: 'not_saved',
              checked_at: new Date().toISOString(),
              version_id: version,
            },
            codex: {
              state: 'signed_out',
              refreshing: false,
              checked_at: new Date().toISOString(),
              version_id: null,
            },
          },
    )
    own(() => worker.close())
    const read = () => requestProviderStatus(fixture.api.pool, fixture.config, 500)
    let first = await read()
    if (!first) first = await read()
    assert.deepEqual(first?.hostKeys, { claude: false, codex: true })
    host = false
    const next = await read()
    assert.ok(next && next.claude.state === 'not_saved' && next.codex.state === 'signed_out')
    assert.strictEqual(next.claude.version_id, version)
    assert.strictEqual(next.codex.version_id, null)
    assert.deepEqual(Object.keys(next.claude).sort(), ['checked_at', 'state', 'version_id'])
    assert.deepEqual(Object.keys(next).sort(), ['claude', 'codex'])
  })

  test(
    'the API asks the session worker through the database and gives up at its deadline',
    { timeout: 90000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const requests = await eavesdrop(fixture, STATUS_REQUEST_CHANNEL)
      own(() => requests.close())
      const replies = await eavesdrop(fixture, STATUS_REPLY_CHANNEL)
      own(() => replies.close())

      // No worker: the request ends at its deadline and returns its connection.
      let started = Date.now()
      assert.strictEqual(
        await requestProviderStatus(fixture.api.pool, fixture.config, 300),
        undefined,
      )
      assert.ok(Date.now() - started < 1500)

      // A reply forged for the request in flight, with a wrong MAC, is ignored.
      requests.payloads.length = 0
      const forged = requestProviderStatus(fixture.api.pool, fixture.config, 600)
      await waitUntil(() => requests.payloads.length === 1, 'the request')
      await fixture.db.pool.query('SELECT pg_notify($1, $2)', [
        STATUS_REPLY_CHANNEL,
        'f'.repeat(64) +
          '.' +
          JSON.stringify({ id: bodyOf(requests.payloads[0]).id, status: display }),
      ])
      assert.strictEqual(await forged, undefined)

      // Taking a connection counts against the deadline too.
      const held: PoolClient[] = []
      try {
        // One at a time, so a failed checkout still leaves the others released below.
        while (held.length < fixture.api.pool.options.max) {
          held.push(await fixture.api.pool.connect())
        }
        started = Date.now()
        assert.strictEqual(
          await requestProviderStatus(fixture.api.pool, fixture.config, 300),
          undefined,
        )
        assert.ok(Date.now() - started < 1000)
      } finally {
        // Released either way, so a failure here never leaves the fixture's pool unable to end.
        for (const client of held) {
          client.release()
        }
      }

      let reads = 0
      let slow = false
      const worker = serveProviderStatusRequests(fixture.runner.pool, fixture.config, async () => {
        reads++
        if (slow) {
          await new Promise((resolve) => setTimeout(resolve, 800))
        }
        return statuses
      })
      // Released before the fixture, whose cleanup waits for the worker's connection.
      own(() => worker.close())
      let answer: unknown
      for (let i = 0; i < 50 && !answer; i++) {
        answer = await requestProviderStatus(fixture.api.pool, fixture.config, 300)
      }
      assert.deepEqual(answer, display)

      // A replayed request is answered once.
      requests.payloads.length = 0
      replies.payloads.length = 0
      assert.deepEqual(await requestProviderStatus(fixture.api.pool, fixture.config), display)
      // TODO(#426): the eavesdropping LISTEN may not have received the request yet, so this can be undefined.
      const original = requests.payloads[0]
      for (let i = 0; i < 3; i++) {
        await fixture.db.pool.query('SELECT pg_notify($1, $2)', [STATUS_REQUEST_CHANNEL, original])
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      const replyIds = replies.payloads.map((payload) => bodyOf(payload).id)
      assert.deepEqual(replyIds, [bodyOf(original).id])

      // A request signed for another secret or scope is not answered.
      const before = reads
      for (const other of [
        { ...fixture.config, channelSecret: 'another-channel-secret-of-enough-length' },
        { ...fixture.config, targetContextId: '00000000-0000-4000-8000-0000000000aa' },
      ]) {
        assert.strictEqual(await requestProviderStatus(fixture.api.pool, other, 300), undefined)
      }
      assert.strictEqual(reads, before)

      // A worker that answers after the deadline is not waited for, and sends nothing late.
      slow = true
      replies.payloads.length = 0
      started = Date.now()
      assert.strictEqual(
        await requestProviderStatus(fixture.api.pool, fixture.config, 300),
        undefined,
      )
      assert.ok(Date.now() - started < 700)
      await new Promise((resolve) => setTimeout(resolve, 900))
      assert.deepEqual(replies.payloads, [])
      slow = false
      assert.deepEqual(await requestProviderStatus(fixture.api.pool, fixture.config), display)

      // The API's connection lost while it waits ends that read, without failing the process.
      slow = true
      const waiting = requestProviderStatus(fixture.api.pool, fixture.config, 1500)
      await new Promise((resolve) => setTimeout(resolve, 150))
      const killed = await fixture.db.pool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND usename = $1 AND query LIKE '%pg_notify%'`,
        [fixture.api.name],
      )
      assert.strictEqual(killed.rowCount, 1)
      started = Date.now()
      assert.strictEqual(await waiting, undefined)
      assert.ok(Date.now() - started < 1400)
      slow = false
      assert.deepEqual(await requestProviderStatus(fixture.api.pool, fixture.config), display)
      assert.strictEqual(fixture.api.pool.waitingCount, 0)
    },
  )

  test(
    'the provider status route reads the worker, with no revision, token or account, and a read after a credential change shares none in flight',
    { timeout: 90000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const alones: boolean[] = []
      // Holds the worker's answers when a test step needs a read to stay in flight.
      let held: Promise<void> = Promise.resolve()
      let release = () => {}
      let codex: BridgeProviderStatuses['codex'] = { state: 'unknown', reason: 'checking' }
      const worker = serveProviderStatusRequests(
        fixture.runner.pool,
        fixture.config,
        async (_budgetMs, alone) => {
          alones.push(alone)
          const answer = { ...statuses, codex }
          await held
          return answer
        },
      )
      // Released before the fixture, whose cleanup waits for the worker's connection.
      own(() => worker.close())
      // Released first, so a test that times out with a read held still lets the worker close.
      own(async () => {
        release()
      })
      let body: ProviderStatusDto | undefined
      for (let i = 0; i < 50; i++) {
        const response = await fixture.http('/agents/provider-status')
        assert.strictEqual(response.status, 200)
        body = response.value as ProviderStatusDto
        if (body.claude.state !== 'unknown') {
          break
        }
        // The route reuses a read for a few seconds; a fresh source reads again.
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      assert.ok(body)
      assert.deepEqual(body.claude, {
        state: 'saved',
        saved_at: '2026-11-23T22:00:00.000Z',
        checked_at: checkedAt,
        last_sign_in_failure: null,
      })
      // No Codex check has finished yet: unknown, never signed out.
      assert.deepEqual(body.codex, {
        state: 'unknown',
        reason: 'checking',
        last_sign_in_failure: null,
      })
      assert.ok(alones.every((alone) => !alone))

      // An answer whose Codex check hasn't finished is never reused, so a client waiting for the
      // check reads the worker each time; a settled one is reused within the window.
      codex = { state: 'signed_in', checked_at: checkedAt, refreshing: true }
      const asked = alones.length
      const waiting = (await fixture.http('/agents/provider-status')).value as ProviderStatusDto
      assert.ok(waiting.codex.state === 'signed_in' && waiting.codex.refreshing)
      assert.strictEqual(alones.length, asked + 1)
      codex = { state: 'signed_in', checked_at: checkedAt, refreshing: false }
      const settled = (await fixture.http('/agents/provider-status')).value as ProviderStatusDto
      assert.ok(settled.codex.state === 'signed_in' && !settled.codex.refreshing)
      assert.strictEqual(alones.length, asked + 2)
      codex = { state: 'signed_out', checked_at: checkedAt, refreshing: false }
      const reused = (await fixture.http('/agents/provider-status')).value as ProviderStatusDto
      assert.strictEqual(reused.codex.state, 'signed_in')
      assert.strictEqual(alones.length, asked + 2)

      // A read in flight when a credential changes is never joined by the read after the change,
      // in the API or in the worker.
      const source = workerStatusSource(fixture.api.pool, fixture.config)
      held = new Promise<void>((resolve) => (release = resolve))
      codex = { state: 'signed_in', checked_at: checkedAt, refreshing: false }
      const before = source()
      let after: ReturnType<typeof source>
      try {
        await waitUntil(() => alones.length === asked + 3, 'the read before the change')
        source.invalidate?.()
        codex = { state: 'signed_out', checked_at: checkedAt, refreshing: false }
        after = source()
        await waitUntil(() => alones.length === asked + 4, 'the read after the change')
      } finally {
        // Released either way, so a failure here never leaves the worker's read held.
        release()
        held = Promise.resolve()
      }
      assert.strictEqual((await after).statuses?.codex.state, 'signed_out')
      assert.strictEqual((await before).statuses?.codex.state, 'signed_in')
      assert.deepEqual(alones.slice(asked + 2), [false, true])
      // Its answer is reused like any other, and the read after that one is plain again.
      assert.strictEqual(await source(), await after)
      assert.strictEqual(alones.length, asked + 4)

      // A status read takes no request for a check: that is the check route's.
      assert.strictEqual((await fixture.http('/agents/provider-status?refresh=true')).status, 400)
    },
  )

  test(
    'without an answering worker, nothing reads as signed out',
    { timeout: 90000 },
    async (t) => {
      const vm = await processingFixture({ profileId: 'shared-vm-agent/4' })
      testCleanup(t).after(() => vm.dispose())
      const silent = await readProviderStatus(
        vm.api.pool,
        vm.config,
        workerStatusSource(vm.api.pool, vm.config),
      )
      assert.deepEqual(
        [silent.claude, silent.codex].map((status) => status.state === 'unknown' && status.reason),
        ['worker_unavailable', 'worker_unavailable'],
      )

      const unreachable = await readProviderStatus(vm.api.pool, vm.config, async () => ({
        statuses: {
          claude: { state: 'unknown', reason: 'vm_unreachable' },
          codex: { state: 'unknown', reason: 'vm_unreachable' },
        },
        readAt: new Date('2026-11-24T00:00:00.000Z'),
      }))
      assert.deepEqual(unreachable, {
        claude: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
        codex: { state: 'unknown', reason: 'vm_unreachable', last_sign_in_failure: null },
        read_at: '2026-11-24T00:00:00.000Z',
      })
    },
  )

  /** A lot and step with no job yet: each holds one job, so each session needs its own. */
  type Slot = { capture: Capture; lot: { id: string }; stage: 'research' | 'images' }

  async function freeSlots(fixture: Fixture, captures: number) {
    const slots: Slot[] = []
    for (let i = 0; i < captures; i++) {
      const capture = await fixture.seedCapture()
      for (const lot of [capture.packetA, capture.packetB]) {
        for (const stage of ['research', 'images'] as const) {
          slots.push({ capture, lot, stage })
        }
      }
    }
    return slots[Symbol.iterator]()
  }

  /** Queues a session in the next free slot and settles its turn through the real session runner. */
  async function settledSession(
    own: Own,
    fixture: Fixture,
    slots: Iterator<Slot>,
    root: string,
    selection: Selection,
    outcome: SessionDriver,
  ) {
    const { capture, lot, stage } = slots.next().value as Slot
    const session = await lotSession(fixture, capture, lot, {
      state: 'queued',
      stage,
      profile: {
        id: 'shared-vm-agent/1',
        agent: { ...selection, model: selection.provider === 'claude' ? 'haiku' : 'gpt-6.1-sol' },
        settingsRevision: '1',
      },
    })
    await ownedTask(own, (signal) =>
      runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            stateRoot: root,
            env: {},
            claudeExecutable: '/unused',
            codexExecutable: '/unused',
          },
          toolUrl: 'http://127.0.0.1:1',
          drivers: { 'shared-vm-agent/1': outcome },
        },
        session.attempt,
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      ),
    )
    return session.attempt
  }

  const refused = (code: string, providerError?: ProviderErrorDto): SessionDriver => {
    return async () => {
      throw new NativeSessionError(code, providerError ? { providerError } : undefined)
    }
  }

  const finishes: SessionDriver = async (turn) => {
    await turn.onStarted({ providerSessionId: 'fixture-session', actualModel: 'haiku' })
  }

  /** Sets a session's queue time; a trigger keeps it immutable, so this bypasses triggers. */
  async function queuedAt(fixture: Fixture, attempt: string, at: string) {
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query('UPDATE agent_session SET queued_at=$2 WHERE attempt_id=$1', [attempt, at])
      await client.query('COMMIT')
    } finally {
      client.release()
    }
  }

  async function lines(fixture: Fixture) {
    const status = await readProviderStatus(fixture.api.pool, fixture.config, async () => ({
      statuses,
      readAt: new Date(),
    }))
    return { claude: status.claude.last_sign_in_failure, codex: status.codex.last_sign_in_failure }
  }

  test('a turn refusal counts only with its own recorded credential and attempt', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
    own(() => fixture.dispose())
    const root = await mkdtemp(join(tmpdir(), 'readiness-'))
    own(() => rm(root, { recursive: true, force: true }))
    const slots = await freeSlots(fixture, 4)
    const selection = { provider: 'claude', authentication: 'api_key', model: 'haiku' } as const
    const version_id = 'b'.repeat(32)
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({ expected_revision: '0', selection }),
    )
    const observe = (version: string, generation: number) =>
      observeDefault(
        fixture.runner.pool,
        selection,
        { epoch: version_id, generation, version_id: version },
        BigInt(generation),
      )
    await observe(version_id, 1)
    const denied = refused('agent_login_required', {
      kind: 'authentication_failed',
      result: null,
      http_status: 401,
    })
    const read = () =>
      readReadiness(fixture.api.pool, fixture.config, async () => ({
        statuses: undefined,
        readAt: new Date(),
      }))
    await settledSession(own, fixture, slots, root, selection, denied)
    assert.deepEqual(await read(), { state: 'ready' })
    // shared-vm/coordinator.ts records the command and the greeting's version before sending.
    const attempt = await settledSession(
      own,
      fixture,
      slots,
      root,
      selection,
      async (turn, context) => {
        const credential = {
          route: 'claude-key',
          version_id,
          run_id: '10000000-0000-4000-8000-000000000001',
        }
        await context.recordChild?.(
          { kind: 'vm', command: JSON.stringify({ credential }) },
          { ...selection, version_id },
        )
        return denied(turn, context)
      },
    )
    const recorded = await fixture.db.pool.query(
      'SELECT version_id FROM agent_attempt_credential WHERE attempt_id=$1',
      [attempt],
    )
    assert.deepEqual(recorded.rows, [{ version_id }])
    assert.deepEqual(await read(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'turn_refused', codex: 'off' },
    })
    // A retry with the same credential is recorded before the provider is asked
    // (shared-vm/coordinator.ts), and says nothing about the credential while it starts.
    await fixture.db.pool.query(
      `INSERT INTO agent_attempt_credential
          (actor_id,target_id,target_context_id,attempt_id,provider,authentication,version_id,turn_count)
        SELECT actor_id,target_id,target_context_id,attempt_id,provider,authentication,version_id,turn_count+1
        FROM agent_attempt_credential WHERE attempt_id=$1`,
      [attempt],
    )
    assert.deepEqual(await read(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'turn_refused', codex: 'off' },
    })
    // A later turn the provider ran with the same credential clears it.
    await settledSession(own, fixture, slots, root, selection, async (turn, context) => {
      const credential = {
        route: 'claude-key',
        version_id,
        run_id: '10000000-0000-4000-8000-000000000002',
      }
      await context.recordChild?.(
        { kind: 'vm', command: JSON.stringify({ credential }) },
        { ...selection, version_id },
      )
      return finishes(turn, context)
    })
    const outcomes = await fixture.db.pool.query(
      'SELECT outcome FROM agent_attempt_credential ORDER BY started_at, turn_count',
    )
    assert.deepEqual(
      outcomes.rows.map((row) => row.outcome),
      ['refused', null, 'accepted'],
    )
    assert.deepEqual(await read(), { state: 'ready' })
    // Claude refusing the account's organisation, with no 401, is a refusal of the credential too.
    await settledSession(own, fixture, slots, root, selection, async (turn, context) => {
      const credential = {
        route: 'claude-key',
        version_id,
        run_id: '10000000-0000-4000-8000-000000000003',
      }
      await context.recordChild?.(
        { kind: 'vm', command: JSON.stringify({ credential }) },
        { ...selection, version_id },
      )
      return refused('agent_login_required', {
        kind: 'oauth_org_not_allowed',
        result: null,
        http_status: null,
      })(turn, context)
    })
    assert.deepEqual(await read(), {
      state: 'no_provider_can_run',
      reasons: { claude: 'turn_refused', codex: 'off' },
    })
  })

  test('of two overlapping turns, the one that settled last decides', async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
    own(() => fixture.dispose())
    const root = await mkdtemp(join(tmpdir(), 'readiness-overlap-'))
    own(() => rm(root, { recursive: true, force: true }))
    const slots = await freeSlots(fixture, 2)
    const selection = {
      provider: 'claude',
      authentication: 'subscription',
      model: 'haiku',
    } as const
    const version_id = 'c'.repeat(32)
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({ expected_revision: '0', selection }),
    )
    await observeDefault(
      fixture.runner.pool,
      selection,
      { epoch: version_id, generation: 1, version_id },
      1n,
    )
    const mounted =
      (run: string, outcome: SessionDriver): SessionDriver =>
      async (turn, context) => {
        const credential = { route: 'claude', version_id, run_id: run }
        await context.recordChild?.(
          { kind: 'vm', command: JSON.stringify({ credential }) },
          { ...selection, version_id },
        )
        return outcome(turn, context)
      }
    const gate = () => {
      let resolve = () => {}
      const promise = new Promise<void>((done) => {
        resolve = done
      })

      return { promise, resolve }
    }
    const started = gate()
    const release = gate()
    // The first turn starts, waits on a tool, and is refused only after the second has finished.
    const first = settledSession(
      own,
      fixture,
      slots,
      root,
      selection,
      mounted('10000000-0000-4000-8000-000000000011', async (turn, context) => {
        started.resolve()
        await release.promise
        return refused('agent_login_required', {
          kind: 'account_on_hold',
          result: null,
          http_status: null,
        })(turn, context)
      }),
    )
    await started.promise
    await settledSession(
      own,
      fixture,
      slots,
      root,
      selection,
      mounted('10000000-0000-4000-8000-000000000012', finishes),
    )
    release.resolve()
    await first
    const stored = await fixture.db.pool.query(
      'SELECT outcome FROM agent_attempt_credential ORDER BY started_at',
    )
    assert.deepEqual(
      stored.rows.map((row) => row.outcome),
      ['refused', 'accepted'],
    )
    const readiness = await readReadiness(fixture.api.pool, fixture.config, async () => ({
      statuses: undefined,
      readAt: new Date(),
    }))
    assert.deepEqual(readiness, {
      state: 'no_provider_can_run',
      reasons: { claude: 'turn_refused', codex: 'off' },
    })
  })

  test(
    'the last-session line shows only a subscription sign-in the provider refused',
    { timeout: 90000 },
    async (t) => {
      const own = ownedResources(t)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
      own(() => fixture.dispose())
      const root = await mkdtemp(join(tmpdir(), 'sign-in-line-'))
      own(() => rm(root, { recursive: true, force: true }))
      const slots = await freeSlots(fixture, 3)
      const claudeSubscription = { provider: 'claude', authentication: 'subscription' } as const
      const codexSubscription = { provider: 'codex', authentication: 'subscription' } as const
      assert.deepEqual(await lines(fixture), { claude: null, codex: null })

      // Missing credentials, a missing token and an unreachable guest are not the provider's refusal.
      const notRefusals = [
        refused('agent_credentials_unavailable'),
        refused('agent_login_required'),
        refused('agent_process_unavailable'),
      ]
      for (const [i, outcome] of notRefusals.entries()) {
        const attempt = await settledSession(own, fixture, slots, root, claudeSubscription, outcome)
        await queuedAt(fixture, attempt, `2026-11-24T00:0${i}:00.000Z`)
        assert.strictEqual((await lines(fixture)).claude, null)
      }

      // Claude's refusal of the subscription, on the latest session.
      const claudeRefusal = await settledSession(
        own,
        fixture,
        slots,
        root,
        claudeSubscription,
        refused('agent_login_required', {
          kind: 'authentication_failed',
          result: null,
          http_status: null,
        }),
      )
      await queuedAt(fixture, claudeRefusal, '2026-11-24T00:10:00.000Z')
      const shown = (await lines(fixture)).claude
      assert.strictEqual(shown?.attempt_id, claudeRefusal)
      const failure = await fixture.db.pool.query(
        'SELECT id, diagnostic FROM agent_session_failure WHERE attempt_id=$1',
        [claudeRefusal],
      )
      assert.deepEqual(shown, {
        attempt_id: claudeRefusal,
        failure_id: failure.rows[0].id,
        failed_at: failure.rows[0].diagnostic.timestamp,
      })

      // An API-key session queued at the same time hides it, as does a newer one that didn't fail.
      // The tying API-key session was refused too, with a 401: only a subscription refusal counts.
      const tie = await settledSession(
        own,
        fixture,
        slots,
        root,
        { provider: 'claude', authentication: 'api_key' },
        refused('agent_login_required', {
          kind: 'authentication_failed',
          result: null,
          http_status: 401,
        }),
      )
      await queuedAt(fixture, tie, '2026-11-24T00:10:00.000Z')
      assert.strictEqual((await lines(fixture)).claude, null)
      await queuedAt(fixture, tie, '2026-11-24T00:09:00.000Z')
      assert.strictEqual((await lines(fixture)).claude?.attempt_id, claudeRefusal)
      const newer = await settledSession(own, fixture, slots, root, claudeSubscription, finishes)
      await queuedAt(fixture, newer, '2026-11-24T00:11:00.000Z')
      assert.strictEqual((await lines(fixture)).claude, null)

      // Codex: an HTTP 401 counts; a newer refusal of another kind hides it.
      assert.strictEqual((await lines(fixture)).codex, null)
      const codexRefusal = await settledSession(
        own,
        fixture,
        slots,
        root,
        codexSubscription,
        refused('agent_turn_failed', { kind: 'other', result: null, http_status: 401 }),
      )
      await queuedAt(fixture, codexRefusal, '2026-11-24T00:12:00.000Z')
      assert.strictEqual((await lines(fixture)).codex?.attempt_id, codexRefusal)
      // Claude's latest session is unaffected by Codex's.
      assert.strictEqual((await lines(fixture)).claude, null)
      // Codex's own refusal kind counts without an HTTP status, and shows through the route.
      const unauthorized = await settledSession(
        own,
        fixture,
        slots,
        root,
        codexSubscription,
        refused('agent_turn_failed', { kind: 'unauthorized', result: null, http_status: null }),
      )
      await queuedAt(fixture, unauthorized, '2026-11-24T00:12:30.000Z')
      const route = (await fixture.http('/agents/provider-status')).value as ProviderStatusDto
      assert.strictEqual(route.codex.last_sign_in_failure?.attempt_id, unauthorized)
      assert.strictEqual(route.claude.last_sign_in_failure, null)
      // The status response is unchanged, so a tab from before the summary read still decodes it.
      validate('ProviderStatus', route)
      // The summary read gives the same lines from stored state alone, without the status read.
      const summary = (await fixture.http('/agents/sign-in-failures'))
        .value as ProviderSignInFailuresDto
      assert.deepEqual(summary, {
        claude: route.claude.last_sign_in_failure,
        codex: route.codex.last_sign_in_failure,
      })
      const rateLimited = await settledSession(
        own,
        fixture,
        slots,
        root,
        codexSubscription,
        refused('agent_turn_failed', {
          kind: 'usageLimitExceeded',
          result: null,
          http_status: 429,
        }),
      )
      await queuedAt(fixture, rateLimited, '2026-11-24T00:13:00.000Z')
      assert.strictEqual((await lines(fixture)).codex, null)

      // Another scope sees none of these sessions.
      const other = await readProviderStatus(
        fixture.api.pool,
        { ...fixture.config, targetContextId: '00000000-0000-4000-8000-0000000000bb' },
        async () => ({ statuses, readAt: new Date() }),
      )
      assert.strictEqual(other.claude.last_sign_in_failure, null)
      assert.strictEqual(other.codex.last_sign_in_failure, null)
    },
  )

  test(
    'a VM turn the provider refused sign-in for, through the real session runner, is the last-session line',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'status-refusal-'))
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/1' })
      own(() => fixture.dispose())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      own(async () => {
        bridge.close()
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: {
          id: 'shared-vm-agent/1',
          agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          settingsRevision: '1',
        },
      })
      const offered = await laneOffer(t, { port, root }, 'claude', 'plain')
      const session = ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/1': bridge.driver },
          },
          attempt,
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        ),
      )
      const started = await offered.started
      own(async () => {
        started.socket.destroy()
      })
      const frames = await rawGuest(started, { providerStatus: true })
      await frames.read()
      await frames.send({
        provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
      })
      assert.strictEqual((await frames.read()).ok, true)
      await frames.send({
        failure: 'agent_login_required',
        provider_error: { kind: 'authentication_failed', result: null, http_status: 401 },
      })
      // Login required waits for the operator; its diagnostic keeps the provider's refusal.
      assert.strictEqual(await session, 'waiting_for_login')
      const lines = await lastSignInFailures(fixture.api.pool, fixture.config)
      assert.strictEqual(lines.claude?.attempt_id, attempt)
      assert.strictEqual(lines.codex, null)
    },
  )
})
