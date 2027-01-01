import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { commandDigest } from '#/agents/shared-vm/journal.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  DETAIL_WAIT_MS,
  MAX_DETAIL_BYTES,
  recordDetail,
  withRecordedDetail,
} from './journal-detail.ts'
import type { TurnEnd } from './turn-end.ts'

describe('journal-detail', () => {
  const command = { attemptId: 'attempt', turn: '1' }
  const rateLimit = { kind: 'rate_limit', result: 'success', http_status: 429 } as const

  /** An attempt's journal path, with the wait for a write ending only when the test moves `time`. */
  async function journal(t: TestHooks) {
    const time = manualClock()
    useClock(t, time.clock)
    const root = await mkdtemp(join(tmpdir(), 'journal-detail-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    return { root, path: join(root, 'attempt-1'), time }
  }

  test('a failed turn keeps its cause and provider error', async (t) => {
    const log = captureLogs(t)
    const ends: TurnEnd[] = [
      { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' },
      { outcome: 'agent_turn_failed', providerError: rateLimit },
      {
        outcome: 'agent_turn_failed',
        cause: 'agent_admission_timeout',
        providerError: rateLimit,
      },
    ]
    for (const end of ends) {
      const { path } = await journal(t)
      await recordDetail(path, command, end)
      assert.deepEqual(await withRecordedDetail(path, command, end.outcome, 'claude'), end)
    }
    assert.deepEqual(log.records, [])
  })

  test('a Codex tool refusal keeps what it refused', async (t) => {
    const { path } = await journal(t)
    const end: TurnEnd = {
      outcome: 'agent_tool_refused',
      refusedTool: {
        event: 'item',
        type: 'mcpToolCall',
        server: 'intake',
        tool: 'read_mcp_resource',
      },
    }
    await recordDetail(path, command, end)
    assert.deepEqual(await withRecordedDetail(path, command, end.outcome, 'codex'), end)
  })

  test('an end that is only its outcome writes no record, and reading none is silent', async (t) => {
    const log = captureLogs(t)
    const { root, path } = await journal(t)
    for (const outcome of ['done', 'resume_unavailable', 'agent_turn_failed'] as const) {
      await recordDetail(path, command, { outcome })
      assert.deepEqual(await withRecordedDetail(path, command, outcome, 'claude'), { outcome })
    }
    assert.deepEqual(await readdir(root), [])
    assert.deepEqual(log.records, [])
  })

  test('a record that is not whole and for this entry gives the outcome alone', async (t) => {
    const log = captureLogs(t)
    const digest = commandDigest(command)
    const frame = JSON.stringify({ failure: 'agent_turn_failed', cause: 'agent_memory_exhausted' })
    const whole = `${digest}\n${frame}\n`
    const outcome = 'agent_turn_failed'
    const refused = {
      'another command': `${commandDigest({ ...command, turn: '2' })}\n${frame}\n`,
      'another outcome': whole.replace('agent_turn_failed', 'agent_login_required'),
      'cut inside the frame': whole.slice(0, -9),
      'cut before its last newline': whole.slice(0, -1),
      'more after the frame': whole + frame + '\n',
      'not an object': `${digest}\n["secret"]\n`,
      oversized: `${digest}\n${frame}${' '.repeat(MAX_DETAIL_BYTES)}\n`,
      empty: '',
    }
    const { path } = await journal(t)
    await writeFile(path + '.detail', whole)
    assert.deepEqual(await withRecordedDetail(path, command, outcome, 'claude'), {
      outcome,
      cause: 'agent_memory_exhausted',
    })
    assert.deepEqual(log.records, [])
    for (const [name, text] of Object.entries(refused)) {
      await writeFile(path + '.detail', text)
      const before = log.records.length
      assert.deepEqual(
        await withRecordedDetail(path, command, outcome, 'claude'),
        { outcome },
        name,
      )
      const written = log.records.slice(before)
      assert.strictEqual(written.length, 1, name)
      assert.containSubset(written[0], { event: 'journal_detail_unavailable', reason: 'invalid' })
    }
    assert.notInclude(log.lines.join(''), 'secret')
  })

  test('a field the reader does not know is dropped alone, and its value is not logged', async (t) => {
    const log = captureLogs(t)
    const { path } = await journal(t)
    const frame = {
      failure: 'agent_turn_failed',
      cause: 'secret-value',
      provider_error: rateLimit,
    }
    await writeFile(path + '.detail', commandDigest(command) + '\n' + JSON.stringify(frame) + '\n')
    assert.deepEqual(await withRecordedDetail(path, command, 'agent_turn_failed', 'claude'), {
      outcome: 'agent_turn_failed',
      providerError: rateLimit,
    })
    assert.strictEqual(log.records.length, 1)
    assert.containSubset(log.records[0], {
      event: 'turn_end_field_dropped',
      hop: 'journal',
      field: 'cause',
      reason: 'unregistered',
    })
    assert.notInclude(log.lines.join(''), 'secret-value')
  })

  test('a record that cannot be written or read costs only the detail', async (t) => {
    const log = captureLogs(t)
    const { path } = await journal(t)
    await mkdir(path + '.detail')
    await recordDetail(path, command, {
      outcome: 'agent_turn_failed',
      cause: 'agent_memory_exhausted',
    })
    assert.deepEqual(await withRecordedDetail(path, command, 'agent_turn_failed', 'claude'), {
      outcome: 'agent_turn_failed',
    })
    assert.deepEqual(
      log.records.map(({ event, reason }) => ({ event, reason })),
      [
        { event: 'journal_detail_unavailable', reason: 'write_failed' },
        { event: 'journal_detail_unavailable', reason: 'read_failed' },
      ],
    )
  })

  test('a slow write is left to finish once the wait is over', async (t) => {
    const log = captureLogs(t)
    const { root, path, time } = await journal(t)
    const end: TurnEnd = { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' }
    const recording = recordDetail(path, command, end)
    // No file operation can complete before this turn of the event loop ends.
    time.advance(DETAIL_WAIT_MS)
    await recording
    assert.strictEqual(log.records.length, 1)
    assert.containSubset(log.records[0], {
      event: 'journal_detail_unavailable',
      reason: 'write_slow',
    })
    // The write goes on, so a later reader can still find it.
    while (!(await readFile(path + '.detail', 'utf8').catch(() => '')).endsWith('\n')) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.deepEqual(await withRecordedDetail(path, command, end.outcome, 'claude'), end)
    assert.deepEqual(await readdir(root), ['attempt-1.detail'])
  })
})
