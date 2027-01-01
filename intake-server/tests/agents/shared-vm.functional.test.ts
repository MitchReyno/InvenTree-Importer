import { useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { formedLotBatch } from '../support/lot-sessions.ts'

useSystemClock()

const PROFILE = 'shared-vm-agent/4'

describe('shared-vm', () => {
  for (const route of [
    'claude',
    'codex',
    'personal-subscription',
    'chatgpt-subscription',
  ] as const) {
    const chatgpt = route === 'chatgpt-subscription'
    const live = chatgpt || route === 'personal-subscription'
    const provider = chatgpt ? 'codex' : live ? 'claude' : route
    test(
      'paired guest runs a sealed ' + route + ' session through Processing',
      {
        skip:
          !process.env.INTAKE_VM_PAIR ||
          (chatgpt && process.env.INTAKE_TEST_LIVE_CODEX !== 'chatgpt-subscription') ||
          (live && !chatgpt && process.env.INTAKE_TEST_LIVE_CLAUDE !== 'personal-subscription'),
        timeout: live ? 300000 : 180000,
      },
      async (t) => {
        const { fixture, startResearch } = await formedLotBatch(t, {
          count: 1,
          selection: live
            ? {
                provider,
                authentication: 'subscription',
                model: chatgpt ? 'gpt-6.1-sol' : 'haiku',
              }
            : { provider, authentication: 'api_key', model: 'fake-' + provider + '-model' },
          sessionConcurrency: 1,
        })
        const stateRoot = await mkdtemp(join(tmpdir(), 'bench-paired-worker-'))
        t.after(() => rm(stateRoot, { recursive: true, force: true }))
        const worker = spawn(
          process.execPath,
          ['--import', 'tsx', 'src/agents/session/session-worker-main.ts'],
          {
            env: {
              PATH: process.env.PATH,
              HOME: stateRoot,
              USER: process.env.USER,
              INTAKE_VM_PAIR: process.env.INTAKE_VM_PAIR,
              INTAKE_VM_PORT: process.env.INTAKE_VM_PORT,
              INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
              INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
              INTAKE_AGENT_WRITER_DATABASE_URL: fixture.writer.url,
              INTAKE_AGENT_STATE_ROOT: stateRoot,
              INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com',
              INTAKE_ACTOR_ID: fixture.config.actorId,
              INTAKE_TARGET_ID: fixture.config.targetId,
              INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
              INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
              INTAKE_PROCESSING_PROFILE: PROFILE,
              INTAKE_CLAUDE_EXECUTABLE: '/host-provider-must-never-run',
              INTAKE_CODEX_EXECUTABLE: '/host-provider-must-never-run',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        const exited = once(worker, 'exit')
        let logs = ''
        worker.stdout.on('data', (b) => (logs += b.toString()))
        worker.stderr.on('data', (b) => (logs += b.toString()))
        try {
          // The fixture claims nothing here, so the worker's own claim forms the session.
          const job = await fixture.beforeClaim(() => startResearch(0))
          const deadline = Date.now() + (live ? 180000 : 90000)
          let session
          while (Date.now() < deadline && worker.exitCode === null) {
            const result = await fixture.db.pool.query(
              `SELECT s.attempt_id,s.session_state,s.native_session_id,s.actual_model,a.profile_id,
                 convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version' AS input
               FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
               JOIN agent_session s ON s.attempt_id=a.id JOIN processing_input i ON i.id=a.input_id
               WHERE j.id=$1`,
              [job],
            )
            session = result.rows[0]
            if (session && !['running', 'queued'].includes(session.session_state)) break
            await delay(200)
          }
          if (live && session?.session_state === 'waiting_input') {
            const questions = await fixture.db.pool.query(
              "SELECT 1 FROM processing_question WHERE attempt_id=$1 AND state='open'",
              [session.attempt_id],
            )
            assert.ok(questions.rowCount)
          } else {
            assert.equal(
              session?.session_state,
              'finished',
              JSON.stringify(session) + ' ' + logs.slice(-1000),
            )
          }
          assert.equal(session.profile_id, PROFILE)
          assert.equal(session.input, 'bench-intake-input/7')
          if (live) {
            assert.match(
              session.actual_model,
              chatgpt ? /^gpt-6\.1-sol$/ : /^claude-haiku[-a-z0-9.]*$/,
            )
            t.diagnostic(
              'Guest ' +
                provider +
                ' subscription turn: ' +
                session.actual_model +
                ', ' +
                session.session_state,
            )
          }
          assert.ok(session.native_session_id)
          const status = await fixture.db.pool.query(
            "SELECT 1 FROM agent_session_outbox WHERE kind='status' AND session_id=$1",
            [session.attempt_id],
          )
          if (!live) assert.equal(status.rowCount, 1)
        } finally {
          worker.kill('SIGTERM')
          await exited
        }
      },
    )
  }
})
