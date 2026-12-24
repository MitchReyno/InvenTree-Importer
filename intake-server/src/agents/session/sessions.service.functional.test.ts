import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { writeFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, readdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { validate, type SessionFailureDto, type SessionHistoryDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { sealed } from '#/processing/model.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { ASK_GUIDANCE } from '#/agents/tools/ask-guidance.ts'
import {
  interruptRunningSessions,
  queueSessionResume,
  runSessionTurn,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { runClaudeSession } from '#/agents/session/session-adapters.ts'
import { TurnEnding } from './turn/turn-error.ts'
import { agentEnvironment } from '#/agents/environment.ts'
import { holdItemWrite, loggedBlocking } from '#test/support/held-write.ts'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'

useSystemClock()

describe('sessions', () => {
  type Provider = 'claude' | 'codex'

  async function sessionHarness(provider: Provider, { guestTools = false } = {}) {
    const fixture = await processingFixture()
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    const root = await mkdtemp(join(tmpdir(), 'session-adapter-test-'))
    const executable = join(root, 'provider.cjs')
    await writeFile(
      executable,
      '#!/usr/bin/env node\n' +
        (await readFile(
          new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
          'utf8',
        )),
      { mode: 0o700 },
    )
    const stateRoot = join(root, 'state')
    await mkdir(stateRoot, { mode: 0o700 })
    const logFile = join(root, 'session.log')
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: {
        id: 'native-agent/2',
        agent: { provider, authentication: 'api_key', model: `fake-${provider}-model` },
        settingsRevision: '1',
      },
    })
    const host = {
      codexExecutable: executable,
      claudeExecutable: executable,
      // As the VM's guest sets them (`shared-vm/turns/native-turn.ts`).
      ...(guestTools ? { guest: true, guestKey: { provider, key: 'synthetic-only' } } : {}),
      guestTools,
      stateRoot,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        OPENAI_API_KEY: 'synthetic-only',
        ANTHROPIC_API_KEY: 'synthetic-only',
      },
    }
    const sessionDirectory = join(stateRoot, 'sessions', session.job)
    await mkdir(join(stateRoot, 'sessions'), { mode: 0o700 })
    await mkdir(sessionDirectory, { mode: 0o700 })
    /** The fake reads its mode from the private session directory it runs in. */
    const deps = (
      mode: string,
      turnDeadlineMs?: number,
      settings: Record<string, unknown> = {},
    ) => {
      writeFileSync(
        join(sessionDirectory, 'fake-session.json'),
        JSON.stringify({ ...settings, mode, log: logFile }),
      )
      return {
        pool: fixture.runner.pool,
        config: fixture.config,
        host,
        toolUrl: server.url,
        turnDeadlineMs,
      }
    }
    const events = async () =>
      (await readFile(logFile, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    const state = async () =>
      (
        await fixture.db.pool.query<{ session_state: string; capability_sha256: Buffer | null }>(
          'SELECT session_state,capability_sha256 FROM agent_session WHERE attempt_id=$1',
          [session.attempt],
        )
      ).rows[0]
    const chat = (key: string, text: string) =>
      submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        lineageId: session.job,
        actorId: fixture.identity.actor,
        idempotencyKey: key,
        kind: 'chat',
        payload: { text },
      })
    /** Cancels the attempt as the operator does. */
    const cancel = async () => {
      const job = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM processing_job WHERE id=$1',
        [session.job],
      )
      const cancelled = await fixture.http(
        `/batches/${session.manifest.batch_id}/processing/${session.job}/cancellation`,
        { expected_revision: job.rows[0].revision, attempt_id: session.attempt },
      )
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
    }
    const toolStatus = (token: string) =>
      fetch(server.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }).then((response) => response.status)
    return {
      fixture,
      session,
      stateRoot,
      logFile,
      deps,
      events,
      state,
      chat,
      cancel,
      toolStatus,
      async dispose() {
        await server.close()
        await fixture.dispose()
      },
    }
  }

  // These only test the output limits: the CLI makes the images up. Each case is over the 256 KiB
  // line and 2 MiB total of a session without tools.
  for (const [provider, guestTools, mode, shown] of [
    ['claude', true, 'guest-image-echo', 'image results'],
    ['claude', false, 'image-echo', 'image results'],
    ['claude', false, 'preview-echo', 'a full question preview'],
    ['codex', false, 'image-echo', 'image results'],
  ] as const) {
    test(
      `${provider}: a session ${guestTools ? 'with VM tools' : 'on the host'} takes ${shown} its CLI repeats`,
      { timeout: 60000 },
      async (t) => {
        const own = ownedResources(t)
        const harness = await sessionHarness(provider, { guestTools })
        own(() => harness.dispose())
        const outcome = await ownedTask(own, (signal) =>
          runSessionTurn(harness.deps(mode), harness.session.attempt, signal),
        )
        assert.strictEqual(outcome, 'finished', JSON.stringify(await harness.events()))
      },
    )
  }

  test(
    'claude: a guest tool session starts with exactly the guest tools and refuses another',
    { timeout: 60000 },
    async () => {
      const admitted = await sessionHarness('claude', { guestTools: true })
      try {
        const outcome = await runSessionTurn(
          admitted.deps('guest-tools'),
          admitted.session.attempt,
          new AbortController().signal,
        )
        assert.strictEqual(outcome, 'finished', JSON.stringify(await admitted.events()))
        const started = (await admitted.events()).find((event) => event.event === 'builtins')
        assert.strictEqual(started?.bare, false)
        assert.deepEqual(started?.tools, [
          'Bash',
          'Read',
          'Write',
          'Edit',
          'Glob',
          'Grep',
          'WebSearch',
          'WebFetch',
        ])
      } finally {
        await admitted.dispose()
      }
      const widened = await sessionHarness('claude', { guestTools: true })
      try {
        const outcome = await runSessionTurn(
          widened.deps('guest-extra-tool'),
          widened.session.attempt,
          new AbortController().signal,
        )
        assert.strictEqual(outcome, 'failed', JSON.stringify(await widened.events()))
      } finally {
        await widened.dispose()
      }
    },
  )

  test(
    'claude: a VM tools session keeps its own, smaller line limit',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const harness = await sessionHarness('claude', { guestTools: true })
      own(() => harness.dispose())
      const outcome = await ownedTask(own, (signal) =>
        runSessionTurn(
          harness.deps('preview-echo', undefined, { toolProfile: true }),
          harness.session.attempt,
          signal,
        ),
      )
      assert.strictEqual(outcome, 'failed', JSON.stringify(await harness.events()))
      const retained = await harness.fixture.db.pool.query(
        'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
        [harness.session.attempt],
      )
      assert.strictEqual(retained.rows[0].diagnostic.code, 'agent_frame_capacity')
    },
  )

  for (const guestTools of [false, true]) {
    test(
      `claude: an API-key session ${guestTools ? 'on the VM' : 'on the host'} runs only on the key`,
      { timeout: 60000 },
      async () => {
        const keyed = await sessionHarness('claude', { guestTools })
        try {
          const outcome = await runSessionTurn(
            keyed.deps(guestTools ? 'guest-tools' : 'normal'),
            keyed.session.attempt,
            new AbortController().signal,
          )
          assert.strictEqual(outcome, 'finished', JSON.stringify(await keyed.events()))
          const started = (await keyed.events()).find((event) => event.event === 'builtins')
          assert.strictEqual(started?.bare, !guestTools)
        } finally {
          await keyed.dispose()
        }
        const signedIn = await sessionHarness('claude', { guestTools })
        try {
          const outcome = await runSessionTurn(
            signedIn.deps(guestTools ? 'guest-tools' : 'normal', undefined, {
              apiKeySource: 'none',
            }),
            signedIn.session.attempt,
            new AbortController().signal,
          )
          assert.strictEqual(outcome, 'failed', JSON.stringify(await signedIn.events()))
          const retained = await signedIn.fixture.db.pool.query(
            'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
            [signedIn.session.attempt],
          )
          assert.strictEqual(retained.rows[0].diagnostic.code, 'agent_policy_refused')
        } finally {
          await signedIn.dispose()
        }
      },
    )
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: a session that reports another tool at start is refused`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          const outcome = await runSessionTurn(
            h.deps('extra-tool'),
            h.session.attempt,
            new AbortController().signal,
          )
          assert.strictEqual(outcome, 'failed', JSON.stringify(await h.events()))
          const current = await h.state()
          assert.strictEqual(current.session_state, 'failed')
          assert.strictEqual(current.capability_sha256, null)
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: operator chat reaches the running turn and is acknowledged`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          const running = runSessionTurn(
            h.deps('deliver'),
            h.session.attempt,
            new AbortController().signal,
          )
          const deadline = Date.now() + 20000
          while ((await h.state()).session_state !== 'running' && Date.now() < deadline) {
            await delay(50)
          }
          const receipt = await h.chat('chat-1', 'The reel is 1k ohm.')
          assert.strictEqual(await running, 'finished')
          const events = await h.events()
          const delivered = events.find((event) => event.event === 'delivered')
          assert.match(String(delivered?.text), new RegExp(receipt.item_id))
          const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
            'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
            [h.session.job],
          )
          assert.strictEqual(cursor.rows[0].acked_seq, receipt.seq)
          const config = events.find((event) => event.event === 'mcp-config')
          if (provider === 'claude') {
            assert.strictEqual(config?.contains_capability, false)
          }
          const capability = String(events.find((event) => event.event === 'capability')?.value)
          assert.strictEqual(await h.toolStatus(capability), 401)
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: a finished session resumes with queued chat and the old capability is refused`,
      { timeout: 90000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
            'finished',
          )
          const first = String(
            (await h.events()).find((event) => event.event === 'capability')?.value,
          )
          await h.chat('chat-1', 'Please check the back label.')
          const woken = await transaction(h.fixture.runner.pool, (client) =>
            queueSessionResume(client, h.session.job),
          )
          assert.strictEqual(woken, h.session.attempt)
          assert.strictEqual(
            await runSessionTurn(h.deps('reply'), h.session.attempt, new AbortController().signal),
            'finished',
          )
          const events = await h.events()
          const resumed = events.find((event) => event.event === 'resume')
          assert.ok(resumed?.id, 'the provider conversation was resumed')
          const openings = events.filter((event) => event.event === 'opening')
          assert.match(String(openings.at(-1)?.text), /1 new inbox item/)
          const replies = await h.fixture.db.pool.query(
            "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='reply'",
            [h.session.attempt],
          )
          assert.strictEqual(replies.rowCount, 1)
          assert.strictEqual(await h.toolStatus(first), 401)
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: a stepped question asked by the CLI is answered through the API and read from the inbox`,
      { timeout: 90000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          await runSessionTurn(h.deps('ask-steps'), h.session.attempt, new AbortController().signal)
          const asked = (await h.events()).find((event) => event.event === 'asked')
          assert.strictEqual(asked?.ok, true, JSON.stringify(await h.events()))
          // The opening this provider's CLI received carries the one-question guidance.
          const opening = (await h.events()).find((event) => event.event === 'opening')
          const instructions = (JSON.parse(String(opening?.text)) as { instructions: string })
            .instructions
          assert.ok(instructions.includes(ASK_GUIDANCE), instructions)
          const batch = (await h.fixture.http(`/batches/${h.session.manifest.batch_id}`)).value as {
            revision: string
          }
          const answered = await h.fixture.http(
            `/batches/${h.session.manifest.batch_id}/questions/${String(asked?.id)}/answers`,
            {
              schema_version: 'bench-intake-answer/2',
              expected_question_revision: '1',
              expected_capture_revision: batch.revision,
              attempt_id: h.session.attempt,
              input_sha256: sealed(h.session.manifest).digest.toString('hex'),
              steps: [
                { step_id: 'same_part', value: { kind: 'choice', option_id: 'same' } },
                { step_id: 'left', value: { kind: 'number', value: '380', basis: 'estimated' } },
                { step_id: 'place', value: { kind: 'choice', option_id: 'drawer_r4' } },
              ],
            },
          )
          assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
          await transaction(h.fixture.runner.pool, (client) =>
            queueSessionResume(client, h.session.job),
          )
          await runSessionTurn(h.deps('ask-steps'), h.session.attempt, new AbortController().signal)
          const delivered = (await h.events()).find((event) => event.event === 'answer')
          assert.deepEqual(delivered?.payload, {
            question_id: asked?.id,
            answer_id: (answered.value as { answer_id: string }).answer_id,
            steps: [
              {
                step_id: 'same_part',
                value: { kind: 'choice', option_id: 'same', label: 'Yes, same Part' },
              },
              { step_id: 'left', value: { kind: 'number', value: '380', basis: 'estimated' } },
              {
                step_id: 'place',
                value: { kind: 'choice', option_id: 'drawer_r4', label: 'Drawer R4' },
              },
            ],
          })
          // The fake session's history: its question, the operator's answer, read by the session.
          const read = await h.fixture.http(
            `/batches/${h.session.manifest.batch_id}/processing/${h.session.job}/history`,
          )
          assert.strictEqual(read.status, 200, JSON.stringify(read.value))
          validate('SessionHistory', read.value)
          const history = read.value as SessionHistoryDto
          const question = history.entries.find((entry) => entry.details.kind === 'question')
          assert.strictEqual(question?.who, 'agent')
          const answer = history.entries.find((entry) => entry.details.kind === 'answer')
          assert.strictEqual(
            answer?.summary,
            'You answered: Yes, same Part · 380 estimated · Drawer R4',
          )
          assert.ok(answer?.who === 'operator' && answer.read)
          const lotId = h.session.manifest.subject_id!
          assert.deepEqual(answer.details.kind === 'answer' && answer.details.effects, [
            { kind: 'quantity', lot_id: lotId, value: '380', basis: 'estimated' },
            { kind: 'note', subject_id: lotId },
          ])
          assert.ok(answer.links.some((link) => link.kind === 'lot' && link.lot_id === lotId))
          assert.deepEqual(
            history.session.attempts.map((attempt) => [attempt.number, attempt.runs_on]),
            [[1, 'host']],
          )
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: a resume without a transcript keeps the item pending`,
      { timeout: 90000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
            'finished',
          )
          await h.chat('chat-1', 'Anything new?')
          await transaction(h.fixture.runner.pool, (client) =>
            queueSessionResume(client, h.session.job),
          )
          assert.strictEqual(
            await runSessionTurn(
              h.deps('resume-missing'),
              h.session.attempt,
              new AbortController().signal,
            ),
            'resume_unavailable',
          )
          const pending = await h.fixture.db.pool.query<{ count: string }>(
            `SELECT count(*) FROM agent_session_inbox i
         WHERE i.session_lineage_id=$1 AND i.seq > COALESCE((SELECT acked_seq FROM agent_session_cursor c WHERE c.session_lineage_id=$1),0)`,
            [h.session.job],
          )
          assert.strictEqual(pending.rows[0].count, '1')
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: a crash or a worker restart interrupts with no automatic turn`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(h.deps('crash'), h.session.attempt, new AbortController().signal),
            'interrupted',
          )
          // A worker that died mid-turn leaves the session running; the next worker start interrupts it.
          await h.fixture.db.pool.query(
            "UPDATE agent_session SET session_state='running',capability_sha256=$2 WHERE attempt_id=$1",
            [h.session.attempt, Buffer.alloc(32, 7)],
          )
          assert.deepEqual(
            await interruptRunningSessions(h.fixture.runner.pool, h.fixture.config),
            [h.session.attempt],
          )
          const current = await h.state()
          assert.strictEqual(current.session_state, 'interrupted')
          assert.strictEqual(current.capability_sha256, null)
          await expect(
            runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
          ).rejects.toThrow(/session_not_queued/)
        } finally {
          await h.dispose()
        }
      },
    )

    test(
      `${provider}: a child that ignores SIGTERM is reaped and the session is interrupted`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          const shutdown = new AbortController()
          const running = runSessionTurn(
            h.deps('ignore-sigterm'),
            h.session.attempt,
            shutdown.signal,
          )
          const deadline = Date.now() + 20000
          while (
            !(await h.events()).some((event) => event.event === 'tool') &&
            Date.now() < deadline
          ) {
            await delay(50)
          }
          shutdown.abort()
          assert.strictEqual(await running, 'interrupted')
          const current = await h.state()
          assert.strictEqual(current.session_state, 'interrupted')
          assert.strictEqual(current.capability_sha256, null)
        } finally {
          await h.dispose()
        }
      },
    )
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: cancelling a running session aborts the child and frees its slot`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          const running = runSessionTurn(
            h.deps('hold'),
            h.session.attempt,
            new AbortController().signal,
          )
          const deadline = Date.now() + 20000
          while (
            !(await h.events()).some((event) => event.event === 'holding') &&
            Date.now() < deadline
          ) {
            await delay(50)
          }
          await h.cancel()
          assert.strictEqual(await running, 'cancelled')
          const current = await h.state()
          assert.strictEqual(current.session_state, 'cancelled')
          assert.strictEqual(current.capability_sha256, null)
          const slots = await h.fixture.db.pool.query(
            'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
          )
          assert.strictEqual(slots.rowCount, 0)
          const attempt = await h.fixture.db.pool.query<{ state: string }>(
            'SELECT state FROM processing_attempt WHERE id=$1',
            [h.session.attempt],
          )
          assert.strictEqual(attempt.rows[0].state, 'cancelled')
        } finally {
          await h.dispose()
        }
      },
    )
  }

  test('a queued session cancelled before its claim never runs', { timeout: 60000 }, async () => {
    const h = await sessionHarness('claude')
    try {
      await h.fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
        h.session.attempt,
      ])
      assert.strictEqual(
        await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
        'cancelled',
      )
      assert.strictEqual((await h.state()).session_state, 'cancelled')
      assert.strictEqual((await h.events()).length, 0)
    } finally {
      await h.dispose()
    }
  })

  test(
    'codex: a dedicated home with its own configuration is refused before start',
    { timeout: 60000 },
    async () => {
      const h = await sessionHarness('codex')
      try {
        const { writeFile: write, mkdir: makeDir } = await import('node:fs/promises')
        const home = join(h.stateRoot, 'codex-api')
        await makeDir(home, { recursive: true, mode: 0o700 })
        await write(join(home, 'config.toml'), 'model = "other"\n')
        assert.strictEqual(
          await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
          'failed',
        )
        assert.strictEqual((await h.events()).length, 0)
      } finally {
        await h.dispose()
      }
    },
  )

  const item = (type: string, server: string | null = null, tool: string | null = null) => ({
    event: 'item',
    type,
    server,
    tool,
  })
  for (const [mode, refusedTool] of [
    ['loose-policy', undefined],
    ['served-resource', undefined],
    ['command-item', item('commandExecution')],
    ['wrapped-call', item('unknown')],
    ['resource-read', item('mcpToolCall', 'intake', 'read_mcp_resource')],
    ['server-request', { ...item('item/tool/requestUserInput'), event: 'request' }],
  ] as const) {
    test(`codex: ${mode} is refused`, { timeout: 60000 }, async () => {
      const h = await sessionHarness('codex')
      try {
        assert.strictEqual(
          await runSessionTurn(h.deps(mode), h.session.attempt, new AbortController().signal),
          'failed',
        )
        const current = await h.state()
        assert.strictEqual(current.session_state, 'failed')
        assert.strictEqual(current.capability_sha256, null)
        const stored = await h.fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
          'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
          [h.session.attempt],
        )
        assert.deepEqual(stored.rows[0].diagnostic.refused_tool, refusedTool)
      } finally {
        await h.dispose()
      }
    })
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: chat accepted during the turn is acknowledged when the turn succeeds`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          const running = runSessionTurn(
            h.deps('deliver-no-ack'),
            h.session.attempt,
            new AbortController().signal,
          )
          const deadline = Date.now() + 20000
          while ((await h.state()).session_state !== 'running' && Date.now() < deadline) {
            await delay(50)
          }
          const receipt = await h.chat('chat-1', 'The reel is 1k ohm.')
          // Without a read_inbox call the turn still settles finished, not queued again.
          assert.strictEqual(await running, 'finished')
          const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
            'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
            [h.session.job],
          )
          assert.strictEqual(cursor.rows[0].acked_seq, receipt.seq)
        } finally {
          await h.dispose()
        }
      },
    )
  }

  test(
    'a shutdown during the claim settles the session without starting a child',
    { timeout: 60000 },
    async () => {
      const h = await sessionHarness('claude')
      try {
        const shutdown = new AbortController()
        shutdown.abort()
        assert.strictEqual(
          await runSessionTurn(h.deps('normal'), h.session.attempt, shutdown.signal),
          'interrupted',
        )
        assert.strictEqual((await h.events()).length, 0)
        const slots = await h.fixture.db.pool.query(
          'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
        )
        assert.strictEqual(slots.rowCount, 0)
      } finally {
        await h.dispose()
      }
    },
  )

  test(
    'a turn whose attempt is superseded leaves its delivered chat pending',
    { timeout: 60000 },
    async () => {
      const h = await sessionHarness('claude')
      try {
        const running = runSessionTurn(
          h.deps('deliver-no-ack'),
          h.session.attempt,
          new AbortController().signal,
        )
        const deadline = Date.now() + 20000
        while ((await h.state()).session_state !== 'running' && Date.now() < deadline) {
          await delay(50)
        }
        await h.chat('chat-1', 'The reel is 1k ohm.')
        await h.fixture.db.pool.query(
          "UPDATE processing_attempt SET state='superseded' WHERE id=$1",
          [h.session.attempt],
        )
        await running
        const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
          'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
          [h.session.job],
        )
        assert.strictEqual(cursor.rows[0]?.acked_seq ?? '0', '0')
      } finally {
        await h.dispose()
      }
    },
  )

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: a turn that stays alive past its deadline is reaped and fails`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(
              h.deps('hold', 1500),
              h.session.attempt,
              new AbortController().signal,
            ),
            'failed',
          )
          const current = await h.state()
          assert.strictEqual(current.session_state, 'failed')
          assert.strictEqual(current.capability_sha256, null)
          const slots = await h.fixture.db.pool.query(
            'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
          )
          assert.strictEqual(slots.rowCount, 0)
        } finally {
          await h.dispose()
        }
      },
    )
  }

  const PROVIDER_ERRORS = {
    claude: [
      [
        'claude-api-error',
        { kind: 'invalid_request', result: 'error_during_execution', http_status: 529 },
        'validation',
      ],
      ['claude-unlisted-error', { kind: 'unknown', result: null, http_status: null }, 'internal'],
    ],
    codex: [
      [
        'codex-context-error',
        { kind: 'contextWindowExceeded', result: null, http_status: null },
        'resources',
      ],
      [
        'codex-http-error',
        { kind: 'httpConnectionFailed', result: null, http_status: 503 },
        'provider_network',
      ],
    ],
  } as const

  test('codex: a retried error does not end the turn', { timeout: 60000 }, async () => {
    const h = await sessionHarness('codex')
    try {
      assert.strictEqual(
        await runSessionTurn(
          h.deps('codex-retry-error'),
          h.session.attempt,
          new AbortController().signal,
        ),
        'finished',
      )
    } finally {
      await h.dispose()
    }
  })

  for (const provider of ['claude', 'codex'] as const) {
    for (const [mode, expected, category] of PROVIDER_ERRORS[provider]) {
      test(
        `${provider}: a failed turn retains the provider's error kind (${mode})`,
        { timeout: 60000 },
        async () => {
          const h = await sessionHarness(provider)
          try {
            assert.strictEqual(
              await runSessionTurn(h.deps(mode), h.session.attempt, new AbortController().signal),
              'failed',
            )
            const retained = await h.fixture.db.pool.query(
              'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
              [h.session.attempt],
            )
            const diagnostic = retained.rows[0].diagnostic
            assert.strictEqual(diagnostic.code, 'agent_turn_failed')
            assert.deepEqual(diagnostic.provider_error, expected)
            assert.strictEqual(diagnostic.category, category)
            // The provider's own text is never retained.
            assert.strictEqual(JSON.stringify(diagnostic).includes('secret provider text'), false)
          } finally {
            await h.dispose()
          }
        },
      )
    }
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(
      `${provider}: an unqualified executable never starts a turn`,
      { timeout: 60000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(
              h.deps('unknown-version'),
              h.session.attempt,
              new AbortController().signal,
            ),
            'failed',
          )
          assert.strictEqual(
            (await h.events()).some((event) => event.event === 'opening'),
            false,
          )
          const retained = await h.fixture.db.pool.query(
            'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
            [h.session.attempt],
          )
          assert.strictEqual(retained.rows[0].diagnostic.category, 'configuration')
          assert.strictEqual(retained.rows[0].diagnostic.code, 'agent_version_unqualified')
          assert.strictEqual(
            retained.rows[0].diagnostic.cli_version,
            provider === 'claude' ? '2.1.320' : '0.166.1',
          )
          assert.strictEqual(retained.rows[0].diagnostic.stage, 'startup')
        } finally {
          await h.dispose()
        }
      },
    )
    test(
      `${provider}: a legacy conversation preserves pending input without starting resume`,
      { timeout: 90000 },
      async () => {
        const h = await sessionHarness(provider)
        try {
          assert.strictEqual(
            await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
            'finished',
          )
          const directory = join(h.stateRoot, 'sessions', h.session.job)
          for (const name of await readdir(directory)) {
            if (name.startsWith('admission-')) await unlink(join(directory, name))
          }
          const receipt = await h.chat('legacy-chat', 'Please keep this pending.')
          await transaction(h.fixture.runner.pool, (client) =>
            queueSessionResume(client, h.session.job),
          )
          assert.strictEqual(
            await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
            'resume_unavailable',
          )
          assert.strictEqual(
            (await h.events()).some((event) => event.event === 'resume'),
            false,
          )
          const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
            'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
            [h.session.job],
          )
          assert.ok(BigInt(cursor.rows[0]?.acked_seq ?? '0') < BigInt(receipt.seq))
        } finally {
          await h.dispose()
        }
      },
    )
  }
  for (const mode of ['code-mode', 'skills-enabled'] as const) {
    test(`codex: ${mode} drift is refused before inference`, { timeout: 60000 }, async () => {
      const h = await sessionHarness('codex')
      try {
        assert.strictEqual(
          await runSessionTurn(h.deps(mode), h.session.attempt, new AbortController().signal),
          'failed',
        )
        assert.strictEqual(
          (await h.events()).some((event) => event.event === 'opening'),
          false,
        )
      } finally {
        await h.dispose()
      }
    })
  }

  test(
    'claude: a chat the CLI runs as its own turn after the result finishes the turn and is acknowledged',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const h = await sessionHarness('claude')
      own(() => h.dispose())
      const running = ownedTask(own, (signal) =>
        runSessionTurn(
          h.deps('later-turn', undefined, { deliver: true }),
          h.session.attempt,
          signal,
        ),
      )
      const deadline = Date.now() + 20000
      while ((await h.state()).session_state !== 'running' && Date.now() < deadline) {
        await delay(50)
      }
      const receipt = await h.chat('chat-1', 'The reel is 1k ohm.')
      assert.strictEqual(await running, 'finished', JSON.stringify(await h.events()))
      const answered = (await h.events()).find((event) => event.event === 'later-turn')
      assert.match(String(answered?.item), new RegExp(receipt.item_id))
      // The later turn read no inbox, so the turn's own success acknowledged the item.
      const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
        'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
        [h.session.job],
      )
      assert.strictEqual(cursor.rows[0].acked_seq, receipt.seq)
    },
  )

  test('claude: deferred tool calls are refused', { timeout: 60000 }, async () => {
    const h = await sessionHarness('claude')
    try {
      assert.strictEqual(
        await runSessionTurn(
          h.deps('deferred-call'),
          h.session.attempt,
          new AbortController().signal,
        ),
        'failed',
      )
    } finally {
      await h.dispose()
    }
  })

  test(
    'codex: resumed configuration drift does not consume pending input',
    { timeout: 90000 },
    async () => {
      const h = await sessionHarness('codex')
      try {
        assert.strictEqual(
          await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
          'finished',
        )
        const receipt = await h.chat('drift-chat', 'Do not lose this')
        await transaction(h.fixture.runner.pool, (client) =>
          queueSessionResume(client, h.session.job),
        )
        assert.strictEqual(
          await runSessionTurn(
            h.deps('code-mode'),
            h.session.attempt,
            new AbortController().signal,
          ),
          'failed',
        )
        assert.strictEqual(
          (await h.events()).filter((event) => event.event === 'opening').length,
          1,
        )
        const cursor = await h.fixture.db.pool.query<{ acked_seq: string }>(
          'SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1',
          [h.session.job],
        )
        assert.ok(BigInt(cursor.rows[0]?.acked_seq ?? '0') < BigInt(receipt.seq))
      } finally {
        await h.dispose()
      }
    },
  )

  test('claude: effective skill injection is refused', { timeout: 60000 }, async () => {
    const h = await sessionHarness('claude')
    try {
      assert.strictEqual(
        await runSessionTurn(
          h.deps('skills-enabled'),
          h.session.attempt,
          new AbortController().signal,
        ),
        'failed',
      )
    } finally {
      await h.dispose()
    }
  })

  test(
    'a paused batch keeps its queued chat across a worker restart and runs it once resumed',
    { timeout: 90000 },
    async () => {
      const { setBatchPause } = await import('#/agents/pause.service.ts')
      const h = await sessionHarness('claude')
      try {
        assert.strictEqual(
          await runSessionTurn(h.deps('normal'), h.session.attempt, new AbortController().signal),
          'finished',
        )
        const batchId = h.session.manifest.batch_id
        await setBatchPause(h.fixture.api.pool, h.fixture.config, batchId, true)
        await h.chat('chat-1', 'Please check the back label.')
        await transaction(h.fixture.runner.pool, (client) =>
          queueSessionResume(client, h.session.job),
        )
        const seen = (await h.events()).length
        assert.strictEqual(
          await runSessionTurn(h.deps('reply'), h.session.attempt, new AbortController().signal),
          'queued',
        )
        // A worker restart interrupts nothing and starts nothing while the batch is paused.
        assert.deepEqual(
          await interruptRunningSessions(h.fixture.runner.pool, h.fixture.config),
          [],
        )
        assert.strictEqual(
          await runSessionTurn(h.deps('reply'), h.session.attempt, new AbortController().signal),
          'queued',
        )
        assert.strictEqual((await h.events()).length, seen)
        assert.strictEqual((await h.state()).session_state, 'queued')
        const inbox = await h.fixture.db.pool.query(
          'SELECT 1 FROM agent_session_inbox WHERE session_lineage_id=$1',
          [h.session.job],
        )
        assert.strictEqual(inbox.rowCount, 1)

        await setBatchPause(h.fixture.api.pool, h.fixture.config, batchId, false)
        assert.strictEqual(
          await runSessionTurn(h.deps('reply'), h.session.attempt, new AbortController().signal),
          'finished',
        )
        const openings = (await h.events()).filter((event) => event.event === 'opening')
        assert.match(String(openings.at(-1)?.text), /1 new inbox item/)
      } finally {
        await h.dispose()
      }
    },
  )

  test(
    'claude: a write refused after delivery stopped leaves a successful turn, queued again for its item',
    { timeout: 60000 },
    async (t) => {
      const h = await sessionHarness('claude')
      try {
        const text = 'Please check the back label.'
        await h.chat('chat-1', text)
        let cwd = ''
        const release = (name: string) => writeFileSync(join(cwd, name), '')
        // The item's write stays in the app's buffer until the adapter ends the CLI's input.
        holdItemWrite(t, text, () => setImmediate(() => release('release-result')))
        const ending = new (class extends TurnEnding {
          override succeed() {
            super.succeed()
            // The CLI closes its input before stopping delivery wins, so the held write is refused.
            release('release-refusal')
            loggedBlocking(h.logFile, 'stdin-closed')
          }

          override noteRefusedWrite() {
            super.noteRefusedWrite()
            // Once the refusal is confirmed the CLI exits cleanly, whether or not it was stopped.
            setImmediate(() => release('release-exit'))
          }
        })()
        const deps = h.deps('stop-wins')
        const driver: SessionDriver = async (turn, context) => {
          cwd = context.cwd
          const selection = context.manifest.agent!
          await runClaudeSession(
            deps.host,
            selection,
            turn,
            context.cwd,
            agentEnvironment(deps.host, selection, context.cwd),
            context.signal,
            context.rawOutput,
            ending,
          )
        }
        const outcome = await runSessionTurn(
          { ...deps, drivers: { 'native-agent/2': driver } },
          h.session.attempt,
          new AbortController().signal,
        )
        assert.strictEqual(outcome, 'queued', JSON.stringify(await h.events()))
        assert.strictEqual(ending.succeeded, true)
        assert.strictEqual(ending.refusedWrite, true)
        assert.strictEqual(ending.lateDelivery, false)
        assert.deepEqual(await failureCodes(h), [])
        assert.strictEqual((await h.state()).session_state, 'queued')
        assert.strictEqual(await pendingItems(h), 1)
      } finally {
        await h.dispose()
      }
    },
  )

  type SessionHarness = Awaited<ReturnType<typeof sessionHarness>>

  async function failureCodes(h: SessionHarness) {
    const retained = await h.fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1",
      [h.session.attempt],
    )
    return retained.rows.map((row) => row.code)
  }

  /** The operator items the session hasn't acknowledged. */
  async function pendingItems(h: SessionHarness) {
    const pending = await h.fixture.db.pool.query<{ count: string }>(
      `SELECT count(*) FROM agent_session_inbox i
         WHERE i.session_lineage_id=$1 AND i.seq > COALESCE((SELECT acked_seq FROM agent_session_cursor c WHERE c.session_lineage_id=$1),0)`,
      [h.session.job],
    )
    return Number(pending.rows[0].count)
  }

  /**
   * One Claude turn whose CLI refuses the operator's chat while it runs, then ends as `then` says.
   * `agent` is what its agent does with the inbox before the refusal; `onRefused` runs before the CLI
   * goes on.
   */
  async function refusedChatTurn(
    h: SessionHarness,
    settings: { mode?: string; then?: string; agent?: string },
    onRefused: () => Promise<void> = async () => {},
  ) {
    const mode = settings.mode ?? 'after-refused-write'
    const deps = h.deps(mode, undefined, settings)
    let refused = false
    const driver: SessionDriver = async (turn, context) => {
      const selection = context.manifest.agent!
      const ending = new (class extends TurnEnding {
        override noteRefusedWrite() {
          super.noteRefusedWrite()
          refused = true
          void onRefused().then(() => writeFileSync(join(context.cwd, 'release-end'), ''))
        }
      })()

      const logged = async (name: string) => {
        const until = Date.now() + 20_000
        while (!(await h.events()).some((event) => event.event === name)) {
          if (Date.now() > until) {
            throw new Error(`fixture_never_logged_${name}`)
          }
          await delay(10)
        }
      }

      const nextDelivery = async () => {
        // Handed out only once the CLI has closed its input, so its write is refused.
        await logged('stdin-closed')
        const item = await turn.nextDelivery()
        if (item && 'agent' in settings) {
          // The agent acts on the item handed out before the write is refused, so its tool calls
          // take none of the time the turn then waits for the CLI's exit.
          writeFileSync(join(context.cwd, 'handed-out'), '')
          await logged('inbox-acted')
        }
        return item
      }
      await runClaudeSession(
        deps.host,
        selection,
        { ...turn, nextDelivery },
        context.cwd,
        agentEnvironment(deps.host, selection, context.cwd),
        context.signal,
        context.rawOutput,
        ending,
      )
    }
    const outcome = await runSessionTurn(
      { ...deps, drivers: { 'native-agent/2': driver } },
      h.session.attempt,
      new AbortController().signal,
    )
    assert.strictEqual(refused, true, JSON.stringify(await h.events()))
    return outcome
  }

  for (const [name, settings, expected] of [
    // Read, but not acknowledged by a later read: still pending.
    [
      'a success leaves the unacknowledged chat queued, which the next turn is given once',
      { then: 'success', agent: 'read' },
      { state: 'queued', failures: [], pending: 1 },
    ],
    [
      'a success finishes when the agent acknowledged the chat itself',
      { then: 'success', agent: 'acknowledge' },
      { state: 'finished', failures: [], pending: 0 },
    ],
    [
      'a success waits for input when the agent acknowledged the chat and asked a question',
      { then: 'success', agent: 'ask' },
      { state: 'waiting_input', failures: [], pending: 0 },
    ],
    [
      'a failed exit interrupts the session as a process failure',
      { then: 'crash' },
      { state: 'interrupted', failures: ['agent_process_failed'], pending: 1 },
    ],
    [
      'an authentication error waits for a login, whatever the exit',
      { then: 'login-then-crash' },
      { state: 'waiting_for_login', failures: ['agent_login_required'], pending: 1 },
    ],
    [
      'a CLI that keeps running interrupts the session as a delivery failure',
      { mode: 'input-closed' },
      { state: 'interrupted', failures: ['agent_delivery_failed'], pending: 1 },
    ],
  ] as const) {
    test(`claude: after a refused chat, ${name}`, { timeout: 60000 }, async () => {
      const h = await sessionHarness('claude')
      try {
        await h.chat('chat-1', 'Please check the back label.')
        assert.strictEqual(await refusedChatTurn(h, settings), expected.state)
        assert.strictEqual((await h.state()).session_state, expected.state)
        assert.deepEqual(await failureCodes(h), [...expected.failures])
        assert.strictEqual(await pendingItems(h), expected.pending)
        if (expected.state === 'queued') {
          assert.strictEqual(
            await runSessionTurn(h.deps('reply'), h.session.attempt, new AbortController().signal),
            'finished',
          )
          assert.strictEqual(await pendingItems(h), 0)
          const replies = (await h.events()).filter(
            (event) => event.event === 'tool' && event.name === 'reply',
          )
          assert.strictEqual(replies.length, 1)
        }
      } finally {
        await h.dispose()
      }
    })
  }

  test(
    'claude: a session cancelled after a refused chat settles as cancelled, whatever the CLI then wrote',
    { timeout: 60000 },
    async () => {
      const h = await sessionHarness('claude')
      try {
        await h.chat('chat-1', 'Please check the back label.')
        const outcome = await refusedChatTurn(h, { then: 'success' }, h.cancel)
        assert.strictEqual(outcome, 'cancelled')
        assert.strictEqual((await h.state()).session_state, 'cancelled')
        assert.strictEqual(await pendingItems(h), 1)
      } finally {
        await h.dispose()
      }
    },
  )
})
