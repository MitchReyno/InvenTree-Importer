import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AgentSelectionDto, type SessionHistoryDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('agent-effort', () => {
  /**
   * Registers one teardown that releases what the test acquires, newest first. Every step runs
   * even if an earlier one fails; the failures are reported together.
   */
  function teardown(t: TestHooks) {
    const steps: (() => Promise<unknown>)[] = []
    testCleanup(t).after(async () => {
      const failures: unknown[] = []
      for (const step of steps.reverse()) {
        try {
          await step()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length) {
        throw new AggregateError(failures, 'teardown_failed')
      }
    })
    return (step: () => Promise<unknown>) => {
      steps.push(step)
    }
  }

  /**
   * Runs one turn of a queued `native-agent/2` session through the real driver and the fake CLI
   * in `mode`, and returns the session row's recorded effort.
   */
  async function runSealedTurn(t: TestHooks, agent: AgentSelectionDto, mode = 'normal') {
    const release = teardown(t)
    const fixture = await processingFixture({ profileId: 'native-agent/2' })
    release(() => fixture.dispose())
    const stateRoot = await mkdtemp(join(tmpdir(), 'agent-effort-'))
    release(() => rm(stateRoot, { recursive: true, force: true }))
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    release(() => server.close())
    const executable = join(stateRoot, 'provider.cjs')
    const source = await readFile(new URL('../fixtures/session-agent.cjs', import.meta.url), 'utf8')
    await writeFile(executable, '#!/usr/bin/env node\n' + source)
    await chmod(executable, 0o755)
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: { id: 'native-agent/2', agent, settingsRevision: '1' },
    })
    const cwd = join(stateRoot, 'sessions', session.job)
    await mkdir(cwd, { recursive: true, mode: 0o700 })
    const log = join(stateRoot, 'events')
    await writeFile(join(cwd, 'fake-session.json'), JSON.stringify({ mode, log }))
    const outcome = await runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: {
          codexExecutable: executable,
          claudeExecutable: executable,
          stateRoot,
          env: { PATH: process.env.PATH, OPENAI_API_KEY: 'test-key' },
        },
        toolUrl: server.url,
      },
      session.attempt,
      AbortSignal.timeout(30_000),
    )
    const row = await fixture.db.pool.query<{
      sent_effort: string | null
      actual_model: string | null
    }>('SELECT sent_effort,actual_model FROM agent_session WHERE attempt_id=$1', [session.attempt])
    const history = (
      await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
    ).value as SessionHistoryDto
    const events = (await readFile(log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    return {
      outcome,
      sentEffort: row.rows[0].sent_effort,
      read: history.session.attempts.find((attempt) => attempt.id === session.attempt),
      events,
    }
  }

  test('a session records the effort its turn passed to the CLI, and its read shows it', async (t) => {
    const run = await runSealedTurn(t, {
      provider: 'claude',
      authentication: 'subscription',
      model: 'claude-opus-5-5',
      effort: 'high',
    })
    assert.strictEqual(run.outcome, 'finished', JSON.stringify(run.events))
    assert.strictEqual(run.events.find((event) => event.event === 'claude-args')?.effort, 'high')
    assert.strictEqual(run.sentEffort, 'high')
    assert.strictEqual(run.read?.sent_effort, 'high')
    assert.strictEqual(run.read?.selection?.effort, 'high')
  })

  test('a session on Default records no effort', async (t) => {
    const run = await runSealedTurn(t, {
      provider: 'codex',
      authentication: 'api_key',
      model: 'gpt-6.2-sol',
    })
    assert.strictEqual(run.outcome, 'finished', JSON.stringify(run.events))
    assert.strictEqual(run.sentEffort, null)
    assert.strictEqual(run.read && 'sent_effort' in run.read, false)
  })

  test("an effort the model refuses is recorded as sent, and the provider's refusal fails the turn", async (t) => {
    const run = await runSealedTurn(
      t,
      { provider: 'codex', authentication: 'api_key', model: 'gpt-6.2-sol', effort: 'ultra' },
      'refuse-effort',
    )
    assert.strictEqual(run.outcome, 'failed')
    assert.strictEqual(run.events.filter((event) => event.event === 'turn-start').length, 1)
    assert.strictEqual(run.sentEffort, 'ultra')
  })

  test('a Codex turn that fails between its start and turn/start records no effort', async (t) => {
    // The CLI names a model the session record refuses, so recording the start fails.
    const run = await runSealedTurn(
      t,
      { provider: 'codex', authentication: 'api_key', model: 'gpt-6.2-sol', effort: 'high' },
      'invalid-model',
    )
    assert.strictEqual(run.outcome, 'failed')
    assert.ok(!run.events.some((event) => event.event === 'turn-start'))
    assert.strictEqual(run.sentEffort, null)
  })
})
