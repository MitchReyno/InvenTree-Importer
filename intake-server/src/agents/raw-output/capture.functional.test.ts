import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { execFile } from 'node:child_process'
import { closeSync, constants, openSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import type { AgentSelectionDto, RawOutputCaptureDto } from '@invimport/contracts'
import {
  AgentChild,
  DEFAULT_LIMITS,
  TOOL_SESSION_LIMITS,
  type ChildLimits,
} from '#/agents/child/child.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import {
  rawOutputCutoff,
  RawOutputRecorder,
  RawOutputSink,
  type ChildOutputTap,
} from './raw-output.ts'
import {
  runClaudeSession,
  runCodexSession,
  type SessionTurn,
} from '#/agents/session/session-adapters.ts'
import { rawOutputRoute } from '#/agents/session/session-raw-output.ts'

useSystemClock()

describe('raw-output-capture', () => {
  const KIB = 1024

  function recorder(provider: 'claude' | 'codex' = 'claude') {
    return new RawOutputRecorder({ provider, route: { kind: 'text' }, secrets: [] })
  }

  /** Runs a scripted CLI through `AgentChild` with a recorder, reading every frame it accepts. */
  async function capture(
    script: string,
    {
      limits = DEFAULT_LIMITS,
      rec = recorder(),
      signal = new AbortController().signal,
      beforeRead,
    }: {
      limits?: ChildLimits
      rec?: RawOutputRecorder
      signal?: AbortSignal
      beforeRead?: () => Promise<void>
    } = {},
  ) {
    const child = new AgentChild(
      process.execPath,
      ['-e', script],
      tmpdir(),
      { PATH: process.env.PATH },
      signal,
      'lines',
      limits,
      undefined,
      { tap: rec, providerIsChild: true },
    )
    let error: unknown
    try {
      await beforeRead?.()
      while ((await child.next()) !== undefined) {
        /* read everything */
      }
    } catch (caught) {
      error = caught
    } finally {
      await child.close()
    }
    const record = await rec.finalize(
      new AbortController().signal,
      rawOutputCutoff(performance.now() + 60_000),
    )
    return { error, record }
  }

  function codeOf(error: unknown) {
    return error instanceof NativeSessionError ? error.code : String(error)
  }

  const AFTER_FAILURE = /^\[raw-output: \d+ bytes read after the failure, not kept\]$/

  const frame = (text: string) => `JSON.stringify({type:'system',subtype:'status',text:${text}})`

  // 2.2.2 Refusals.

  test('the output limit refuses the whole chunk with a marker', async () => {
    // Lines under the frame limit, read as they come, until the 2 MiB turn limit is passed.
    const script = `for (let n = 0; n < 12; n++) process.stdout.write(${frame("'x'.repeat(200000)")} + '\\n')`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_output_capacity')
    assert.ok(record)
    assert.match(record.stdout.text, /\[raw-output: \d+ bytes refused: output limit\]/)
    assert.ok(record.stdout.bytes_refused > 0)
    assert.ok(record.stdout.bytes_read > 2 * KIB * KIB)
  })

  test('a line over the frame limit refuses it and the rest of its chunk', async () => {
    const script = `process.stdout.write(${frame("'ok'")} + '\\n' + 'y'.repeat(${300 * KIB}) + '\\n' + ${frame("'after'")} + '\\n')`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_frame_capacity')
    assert.ok(record)
    const lines = record.stdout.text.split('\n')
    assert.strictEqual(JSON.parse(lines[0]!).text, 'ok')
    assert.match(lines[1]!, /^\[raw-output: \d+ bytes refused: frame limit\]$/)
    // The pipe may deliver the write in several chunks; later ones are only counted.
    assert.ok(lines.slice(2).every((line) => AFTER_FAILURE.test(line)))
    assert.ok(!record.stdout.text.includes("'after'") && !record.stdout.text.includes('"after"'))
    assert.ok(record.stdout.bytes_refused > 256 * KIB)
  })

  test('an unterminated line over the frame limit is refused after the loop', async () => {
    const script = `process.stdout.write('z'.repeat(${300 * KIB}))`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_frame_capacity')
    const [first, ...rest] = record!.stdout.text.split('\n')
    assert.match(first!, /^\[raw-output: \d+ bytes refused: frame limit\]$/)
    assert.ok(rest.every((line) => AFTER_FAILURE.test(line)))
  })

  test('an over-limit line written in pieces is refused once and the rest only counted', async () => {
    // The child writes once more when it is stopped, so a later chunk is always seen.
    const script = `
    const piece = 'w'.repeat(${100 * KIB})
    process.on('SIGTERM', () => {
      process.stdout.write('v'.repeat(1000))
      setTimeout(() => process.exit(0), 50)
    })
    let left = 3
    const next = () => { if (left-- > 0) { process.stdout.write(piece); setTimeout(next, 20) } }
    next()
    setTimeout(() => {}, 5000)`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_frame_capacity')
    assert.ok(record)
    const [first, ...rest] = record.stdout.text.split('\n')
    assert.match(first!, /^\[raw-output: \d+ bytes refused: frame limit\]$/)
    assert.strictEqual(rest.length, 1)
    assert.match(rest[0]!, AFTER_FAILURE)
    assert.ok(Number(/(\d+) bytes read after/.exec(rest[0]!)![1]) >= 1000)
    assert.ok(!record.stdout.text.includes('wwww') && !record.stdout.text.includes('vvvv'))
  })

  test('stderr over 128 KiB is refused, and a buffered half line is counted', async () => {
    const script = `
    process.stdout.write('{"type":"system","sub')
    setTimeout(() => process.stderr.write('e'.repeat(${130 * KIB})), 50)`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_output_capacity')
    assert.ok(record)
    assert.ok(record.stderr.bytes_refused > 0)
    assert.strictEqual(record.stderr.bytes_read, 130 * KIB)
    assert.match(record.stdout.text, /\[raw-output: 21 bytes refused: partial line\]/)
    assert.strictEqual(record.stdout.bytes_refused, 21)
  })

  test('the queued-byte limit refuses under the tool-session limits', async () => {
    // Five image-sized lines unread at once pass the tool session's queue limit.
    const script = `for (let n = 0; n < 5; n++) process.stdout.write(${frame("'x'.repeat(1800000)")} + '\\n')`
    const { error, record } = await capture(script, {
      limits: TOOL_SESSION_LIMITS,
      beforeRead: () => new Promise((resolve) => setTimeout(resolve, 1500)),
    })
    assert.strictEqual(codeOf(error), 'agent_output_capacity')
    assert.match(record!.stdout.text, /\[raw-output: \d+ bytes refused: queue limit\]/)
  })

  test('a partial line is counted when the turn is cancelled', async () => {
    const control = new AbortController()
    const script = `process.stdout.write('{"partial":'); setTimeout(() => {}, 10000)`
    const { error, record } = await capture(script, {
      signal: control.signal,
      beforeRead: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        control.abort()
      },
    })
    assert.strictEqual(codeOf(error), 'agent_cancelled')
    assert.match(record!.stdout.text, /\[raw-output: 11 bytes refused: partial line\]/)
  })

  test('a refusal spanning chunks counts every refused byte', async () => {
    const script = `
    process.stdout.write('w'.repeat(${200 * KIB}))
    setTimeout(() => process.stdout.write('w'.repeat(${100 * KIB}) + '\\n'), 50)`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_frame_capacity')
    // The earlier chunks of the line count as refused with the one that passed the limit; output
    // after the refusal is counted as refused too.
    assert.strictEqual(record!.stdout.bytes_refused, record!.stdout.bytes_read)
    assert.ok(record!.stdout.bytes_refused > DEFAULT_LIMITS.frameBytes)
  })

  test('an unterminated last line is marked and the outcome is unchanged', async () => {
    const script = `process.stdout.write(${frame("'one'")} + '\\n' + '{"type":"result"')`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_truncated_frame')
    assert.match(record!.stdout.text, /\[raw-output: unterminated line: 16 bytes\]$/)
  })

  test('output after a failure is counted, not kept', async () => {
    const script = `
    process.on('SIGTERM', () => {
      process.stdout.write(${frame("'late'")} + '\\n')
      setTimeout(() => process.exit(0), 50)
    })
    process.stdout.write('not json\\n')
    setTimeout(() => {}, 5000)`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_protocol_invalid')
    assert.ok(record)
    assert.ok(!record.stdout.text.includes('late'))
    assert.match(record.stdout.text, /\[raw-output: \d+ bytes read after the failure, not kept\]$/)
  })

  test('a long turn under the tool-session limits keeps its head and tail', async () => {
    const script = `for (let n = 0; n < 4000; n++) process.stdout.write(JSON.stringify({type:'system',subtype:'status',n,text:'p '.repeat(370)}) + '\\n')`
    const { error, record } = await capture(script, { limits: TOOL_SESSION_LIMITS })
    assert.strictEqual(error, undefined)
    assert.ok(record)
    assert.strictEqual(record.stdout.lines_read, 4000)
    assert.match(record.stdout.text, /\[raw-output: \d+ lines, \d+ bytes omitted\]/)
    assert.strictEqual(JSON.parse(record.stdout.text.split('\n').at(-1)!).n, 3999)
  })

  // 2.2.3 Invalid lines and memory exhaustion.

  test('a line that is not valid JSON is kept only as a size marker', async () => {
    const { error, record } = await capture(`process.stdout.write('not json at all\\n')`)
    assert.strictEqual(codeOf(error), 'agent_protocol_invalid')
    assert.strictEqual(record!.stdout.text, '[raw-output: line not valid JSON, 15 bytes]')
  })

  test('what follows an invalid line in its chunk is counted as refused, not as a partial line', async () => {
    const script = `process.stdout.write('{"a":1}\\nnope\\n{"b":2}\\n{"c":3}\\n')`
    const { error, record } = await capture(script)
    assert.strictEqual(codeOf(error), 'agent_protocol_invalid')
    assert.deepEqual(record!.stdout.text.split('\n').slice(1), [
      '[raw-output: line not valid JSON, 4 bytes]',
      '[raw-output: 16 bytes refused: after an invalid line]',
    ])
    // The accepted line and its newline are the rest of what was read.
    assert.strictEqual(record!.stdout.bytes_refused, record!.stdout.bytes_read - 8)
  })

  test('a memory kill keeps what the CLI printed before it', async () => {
    let kills = 0
    const rec = recorder()
    const child = new AgentChild(
      process.execPath,
      [
        '-e',
        `process.stdout.write(${frame("'before'")} + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)`,
      ],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
      'lines',
      DEFAULT_LIMITS,
      () => kills,
      { tap: rec, providerIsChild: true },
    )
    kills = 0
    setTimeout(() => (kills = 1), 20)
    let error: unknown
    try {
      while ((await child.next()) !== undefined) {
        /* read */
      }
    } catch (caught) {
      error = caught
    } finally {
      await child.close()
    }
    assert.strictEqual(codeOf(error), 'agent_memory_exhausted')
    const record = await rec.finalize(
      new AbortController().signal,
      rawOutputCutoff(performance.now() + 60_000),
    )
    assert.strictEqual(JSON.parse(record!.stdout.text.split('\n')[0]!).text, 'before')
  })

  // 2.2.4 and 2.2.5 A failing recorder, and no recorder.

  test('a recorder that throws leaves the outcome unchanged', async () => {
    const throwing = new Proxy({} as ChildOutputTap, {
      get: () => () => {
        throw new Error('recorder broke')
      },
    })
    const child = new AgentChild(
      process.execPath,
      ['-e', `process.stdout.write(${frame("'ok'")} + '\\n'); process.stderr.write('note')`],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
      'lines',
      DEFAULT_LIMITS,
      undefined,
      { tap: throwing, providerIsChild: true },
    )
    try {
      assert.strictEqual(((await child.next()) as { text: string }).text, 'ok')
      assert.strictEqual(await child.next(), undefined)
    } finally {
      await child.close()
    }
  })

  test('a probe child without a recorder reads as before', async () => {
    const child = new AgentChild(
      process.execPath,
      ['-e', `process.stdout.write(${frame("'probe'")} + '\\n')`],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
    )
    try {
      assert.strictEqual(((await child.next()) as { text: string }).text, 'probe')
    } finally {
      await child.close()
    }
  })

  // 2.2.6.1 A very long tool turn.

  test('a near-512 MiB tool turn drains within its deadline and keeps its small last error frame', async () => {
    // 4 MiB frames of small objects, with multi-megabyte strings and image echoes near the end.
    const script = `
    const small = JSON.stringify({type:'system',subtype:'status',items:Array.from({length:120000},(_, n)=>({n}))})
    const big = JSON.stringify({type:'system',subtype:'status',text:'m'.repeat(3900000)})
    let written = 0
    // Just under the tool session's 512 MiB turn limit, with the closing lines.
    const target = 512 * 1024 * 1024 - 8 * 1024 * 1024
    const image = (bytes) => JSON.stringify({type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'t',content:[{type:'image',source:{type:'base64',media_type:'image/png',data:'A'.repeat(bytes)}}]}]}})
    function more() {
      while (written < target) {
        const line = (written / (8 * 1024 * 1024)) % 2 < 1 ? small : big
        written += line.length + 1
        if (!process.stdout.write(line + '\\n')) { process.stdout.once('drain', more); return }
      }
      process.stdout.write(image(1700000) + '\\n')
      process.stdout.write(image(200 * 1024) + '\\n')
      process.stdout.write(JSON.stringify({type:'result',subtype:'error_during_execution',is_error:true}) + '\\n')
    }
    more()`
    const started = performance.now()
    const heapBefore = process.memoryUsage().heapUsed
    const { error, record } = await capture(script, { limits: TOOL_SESSION_LIMITS })
    const elapsed = performance.now() - started
    assert.strictEqual(error, undefined)
    assert.ok(record)
    assert.ok(elapsed < 15 * 60 * 1000)
    const lines = record.stdout.text.split('\n')
    assert.strictEqual(JSON.parse(lines.at(-1)!).subtype, 'error_during_execution')
    assert.match(lines.at(-3)!, /^\[raw-output: frame not inspected, \d+ bytes\]$/)
    const smallImage = JSON.parse(lines.at(-2)!)
    assert.strictEqual(
      smallImage.message.content[0].content[0].source.data,
      `[base64: ${200 * KIB} bytes]`,
    )
    assert.ok(record.stdout.bytes_read > 500 * KIB * KIB)
    // Over-budget lines are never parsed and ring entries are owned copies, so extra heap stays
    // well under the ring's 8 MiB plus parser overhead.
    assert.ok(process.memoryUsage().heapUsed - heapBefore < 256 * KIB * KIB)
  })

  test('a heavy tool turn being captured answers cancellation promptly', async () => {
    const control = new AbortController()
    const script = `
    const big = JSON.stringify({type:'system',subtype:'status',text:'m'.repeat(3900000)})
    function more() {
      while (process.stdout.write(big + '\\n')) {}
      process.stdout.once('drain', more)
    }
    more()`
    let cancelledAt = 0
    const { error } = await capture(script, {
      limits: TOOL_SESSION_LIMITS,
      signal: control.signal,
      beforeRead: () => {
        setTimeout(() => {
          cancelledAt = performance.now()
          control.abort()
        }, 1000)
        return Promise.resolve()
      },
    })
    assert.strictEqual(codeOf(error), 'agent_cancelled')
    assert.ok(performance.now() - cancelledAt < 5000)
  })

  // The adapters.

  const TOOLS = ['ask', 'fetch_evidence', 'propose', 'read_inbox', 'reply', 'status']
  const CAPABILITY = 'cap-canary-7c3e1d04-92ab-4f6e'
  const API_KEY = 'sk-ant-api03-adapterCanaryKey0123456789'

  async function harness(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'raw-output-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const executable = join(root, 'provider.cjs')
    const source = await readFile(
      new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
      'utf8',
    )
    await writeFile(executable, '#!/usr/bin/env node\n' + source)
    await chmod(executable, 0o755)
    const tools = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const { id } = JSON.parse(body) as { id: number }
        response.setHeader('content-type', 'application/json')
        response.end(
          JSON.stringify({ jsonrpc: '2.0', id, result: { structuredContent: { ok: true } } }),
        )
      })
    })
    tools.listen(0, '127.0.0.1')
    await once(tools, 'listening')
    testCleanup(t).after(() => tools.close())
    const cwd = join(root, 'session')
    await mkdir(cwd, { mode: 0o700 })
    const codexHome = join(root, 'codex-home')
    await mkdir(codexHome, { mode: 0o700 })
    const bin = join(root, 'bin')
    await mkdir(bin)
    // A stand-in for `flock -s -n -F <lock> <command…>`: held, or runs the command.
    await writeFile(
      join(bin, 'flock'),
      '#!/bin/sh\nshift 4\nif [ "$FAKE_FLOCK" = held ]; then echo "flock: failed to get lock" >&2; exit 1; fi\nexec "$@"\n',
    )
    await chmod(join(bin, 'flock'), 0o755)
    return {
      root,
      cwd,
      executable,
      host: { claudeExecutable: executable, codexExecutable: executable, stateRoot: root, env: {} },
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        CODEX_HOME: codexHome,
        ANTHROPIC_API_KEY: API_KEY,
        OPENAI_API_KEY: 'sk-proj-adapterCanaryOpenAi0123456789',
      },
      toolUrl: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
      useMode: (mode: string) =>
        writeFile(join(cwd, 'fake-session.json'), JSON.stringify({ mode, tools: TOOLS })),
    }
  }

  type Harness = Awaited<ReturnType<typeof harness>>

  function sessionTurn(h: Harness, overrides: Partial<SessionTurn> = {}): SessionTurn {
    return {
      instructions: 'Follow the app rules.',
      text: 'Opening text',
      toolUrl: h.toolUrl,
      capability: CAPABILITY,
      tools: TOOLS,
      nextDelivery: async () => undefined,
      onDelivered: () => {},
      onStarted: async () => {},
      onEffortSent: async () => {},
      ...overrides,
    }
  }

  const selection = (
    provider: 'claude' | 'codex',
    authentication: 'api_key' | 'subscription',
  ): AgentSelectionDto => ({ provider, authentication, model: `${provider}-model` })

  const signal = () => AbortSignal.timeout(20_000)

  async function settle(promise: Promise<unknown>) {
    try {
      await promise
      return undefined
    } catch (error) {
      return error
    }
  }

  function assertNoCanary(record: RawOutputCaptureDto, ...values: string[]) {
    const text = JSON.stringify(record)
    for (const value of values) {
      assert.ok(!text.includes(value), `${value.slice(0, 14)}… leaked`)
    }
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(`a ${provider} API-key turn returns a redacted record on success`, async (t) => {
      const h = await harness(t)
      await h.useMode('raw-output-canary')
      const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
      const run = provider === 'claude' ? runClaudeSession : runCodexSession
      await run(
        h.host,
        selection(provider, 'api_key'),
        sessionTurn(h),
        h.cwd,
        h.env,
        signal(),
        sink,
      )
      const record = await sink.take()
      assert.ok(record)
      assert.strictEqual(record.withheld, undefined)
      assert.match(record.stdout.text, /printed \[redacted: INTAKE_TOOL_CAPABILITY\]/)
      // Reasoning is kept, with the capability in it redacted.
      assert.match(record.stdout.text, /canary reasoning \[redacted: INTAKE_TOOL_CAPABILITY\]/)
      if (provider === 'claude') {
        assert.match(record.stdout.text, /"signature":"\[encrypted reasoning: 3 bytes\]"/)
      }
      assert.strictEqual(record.stderr.text, 'Authorization: [redacted: INTAKE_TOOL_CAPABILITY]')
      assertNoCanary(record, CAPABILITY, API_KEY, 'adapterCanaryOpenAi', h.root)
      if (provider === 'claude') {
        // The admission replies are kept with their reviewed fields.
        assert.match(record.stdout.text, /"type":"control_response"/)
      }
    })
  }

  test('a host subscription turn keeps totals only', async (t) => {
    const h = await harness(t)
    await h.useMode('raw-output-canary')
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    await runClaudeSession(
      h.host,
      selection('claude', 'subscription'),
      sessionTurn(h),
      h.cwd,
      h.env,
      signal(),
      sink,
    )
    const record = await sink.take()
    assert.strictEqual(record?.withheld, 'credentials_unestablished')
    assert.strictEqual(record?.stdout.text, '')
    assert.ok(record!.stdout.bytes_read > 0)
  })

  test('a failed turn keeps its error and its record', async (t) => {
    const h = await harness(t)
    await h.useMode('claude-api-error')
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const error = await settle(
      runClaudeSession(
        h.host,
        selection('claude', 'api_key'),
        sessionTurn(h),
        h.cwd,
        h.env,
        signal(),
        sink,
      ),
    )
    assert.strictEqual(codeOf(error), 'agent_turn_failed')
    const record = await sink.take()
    assert.match(record!.stdout.text, /"subtype":"error_during_execution"/)
  })

  test('an adapter refusal of a well-formed frame keeps that frame', async (t) => {
    const h = await harness(t)
    await h.useMode('deferred-call')
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const error = await settle(
      runClaudeSession(
        h.host,
        selection('claude', 'api_key'),
        sessionTurn(h),
        h.cwd,
        h.env,
        signal(),
        sink,
      ),
    )
    assert.strictEqual(codeOf(error), 'agent_tool_refused')
    const record = await sink.take()
    assert.match(record!.stdout.text, /"name":"advisor"/)
  })

  test('a host callback rejection after output keeps its error, and the sink its record', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const turn = sessionTurn(h, {
      onStarted: async () => {
        throw new Error('callback_failed')
      },
    })
    const error = await settle(
      runClaudeSession(h.host, selection('claude', 'api_key'), turn, h.cwd, h.env, signal(), sink),
    )
    assert.strictEqual((error as Error).message, 'callback_failed')
    const record = await sink.take()
    assert.match(record!.stdout.text, /"subtype":"init"/)
  })

  // 2.2.6 and 2.2.9 No snapshot without a confirmed provider start.

  test('a missing executable returns no snapshot on either adapter', async (t) => {
    const h = await harness(t)
    const host = {
      ...h.host,
      claudeExecutable: join(h.root, 'missing'),
      codexExecutable: join(h.root, 'missing'),
    }
    const claudeSink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const claudeError = await settle(
      runClaudeSession(
        host,
        selection('claude', 'api_key'),
        sessionTurn(h),
        h.cwd,
        h.env,
        signal(),
        claudeSink,
      ),
    )
    assert.strictEqual(codeOf(claudeError), 'agent_version_unavailable')
    assert.strictEqual(await claudeSink.take(), undefined)
    const codexSink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const codexError = await settle(
      runCodexSession(
        host,
        selection('codex', 'api_key'),
        sessionTurn(h),
        h.cwd,
        h.env,
        signal(),
        codexSink,
      ),
    )
    // The adapter's first write can fail before the spawn error arrives; either way nothing ran.
    assert.ok(['agent_process_unavailable', 'agent_input_closed'].includes(codeOf(codexError)))
    assert.strictEqual(await codexSink.take(), undefined)
  })

  test('a guest Codex subscription turn whose Codex is missing gives no snapshot, and one that ran gets a record', async (t) => {
    const h = await harness(t)
    const stderrOnly = join(h.root, 'stderr-only.cjs')
    await writeFile(
      stderrOnly,
      "#!/usr/bin/env node\nprocess.stderr.write('codex: startup failed\\n'); process.exit(2)\n",
    )
    await chmod(stderrOnly, 0o755)
    const run = async (executable: string) => {
      const host = { ...h.host, codexExecutable: executable, guestCodexSubscription: true }
      const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
      const error = await settle(
        runCodexSession(
          host,
          selection('codex', 'subscription'),
          sessionTurn(h),
          h.cwd,
          h.env,
          signal(),
          sink,
        ),
      )
      assert.ok(error instanceof NativeSessionError, String(error))
      return sink.take()
    }
    // Nothing started, so there is nothing to record.
    assert.strictEqual(await run(join(h.root, 'missing-codex')), undefined)
    // Codex itself is the child, so its start is proved and its output kept back, as on the host.
    const record = await run(stderrOnly)
    assert.strictEqual(record?.withheld, 'credentials_unestablished')
    assert.strictEqual(record?.stderr.text, '')
  })

  // 2.2.11 and 2.2.15 The cutoff, and a shutdown during finalization.

  test('a host turn that completes past its capture cutoff has no record', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() - 1))
    await runClaudeSession(
      h.host,
      selection('claude', 'api_key'),
      sessionTurn(h),
      h.cwd,
      h.env,
      signal(),
      sink,
    )
    assert.strictEqual(await sink.take(), undefined)
  })

  /**
   * A token mount whose token file is a FIFO: the reader blocks opening it, then reading it. Opening a
   * writer without blocking succeeds only once the reader is inside `open`, which is the barrier;
   * closing it at teardown lets the reader's thread end.
   */
  async function stalledStore(t: TestHooks, root: string) {
    const store = join(root, 'claude-token')
    await mkdir(store)
    const fifo = join(store, 'secret')
    await promisify(execFile)('mkfifo', [fifo])
    let writer: number | undefined
    testCleanup(t).after(() => {
      if (writer !== undefined) {
        closeSync(writer)
      }
    })
    return {
      store,
      /** Resolves once the reader has entered its blocked read. */
      entered: async () => {
        const until = performance.now() + 2000
        while (writer === undefined) {
          try {
            writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)
          } catch {
            assert.ok(performance.now() < until, 'the store reader never started')
            await new Promise((resolve) => setTimeout(resolve, 5))
          }
        }
      },
    }
  }

  for (const { mode, end } of [
    { mode: 'normal', end: 'timeout' },
    { mode: 'claude-api-error', end: 'timeout' },
    { mode: 'claude-api-error', end: 'shutdown' },
  ] as const) {
    const outcome = mode === 'normal' ? 'finished' : 'failed'
    test(`a ${outcome} Claude VM turn with a stalled final store read: ${end}`, async (t) => {
      const h = await harness(t)
      await h.useMode(mode)
      const { store, entered } = await stalledStore(t, h.root)
      const host = {
        ...h.host,
        guestClaudeToken: 'sk-ant-oat01-fifoCanaryToken0123456789',
        claudeTokenDirectory: store,
      }
      const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
      const error = await settle(
        runClaudeSession(
          host,
          selection('claude', 'subscription'),
          sessionTurn(h),
          h.cwd,
          h.env,
          signal(),
          sink,
        ),
      )
      // The outcome is known before finalization starts its read.
      assert.strictEqual(
        error === undefined ? 'finished' : codeOf(error),
        mode === 'normal' ? 'finished' : 'agent_turn_failed',
      )
      const taking = sink.take()
      await entered()
      if (end === 'shutdown') {
        sink.discard()
        assert.strictEqual(await taking, undefined)
        return
      }
      const record = await taking
      assert.strictEqual(record?.incomplete, true)
      assert.ok(record!.stdout.text.length > 0)
    })
  }

  test('the route table: text only where credentials are known', () => {
    const host = { claudeExecutable: 'c', codexExecutable: 'x', stateRoot: '/s', env: {} }
    assert.strictEqual(rawOutputRoute(host, selection('claude', 'api_key')).kind, 'text')
    assert.strictEqual(rawOutputRoute(host, selection('codex', 'api_key')).kind, 'text')
    assert.strictEqual(rawOutputRoute(host, selection('claude', 'subscription')).kind, 'withheld')
    assert.strictEqual(rawOutputRoute(host, selection('codex', 'subscription')).kind, 'withheld')
    const codexVm = { ...host, guestCodexSubscription: true }
    assert.strictEqual(rawOutputRoute(codexVm, selection('codex', 'subscription')).kind, 'withheld')
    const claudeNoStore = { ...host, guestClaudeToken: 'sk-ant-oat01-x0123456789' }
    assert.strictEqual(
      rawOutputRoute(claudeNoStore, selection('claude', 'subscription')).kind,
      'withheld',
    )
    const claudeVm = { ...claudeNoStore, claudeTokenDirectory: '/run/claude-token' }
    assert.strictEqual(
      rawOutputRoute(claudeVm, selection('claude', 'subscription')).kind,
      'claude_vm_subscription',
    )
  })

  test('a child reaped after writing half a secret to stderr keeps only a cut marker', async () => {
    const secret = 'opaque-reap-canary-0123456789abcdef'
    const rec = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [{ value: secret, label: 'SECRET_X' }],
    })
    const child = new AgentChild(
      process.execPath,
      [
        '-e',
        `process.stdout.write(${frame("'ok'")} + '\\n'); process.stderr.write('t=${secret.slice(0, 15)}'); setTimeout(() => {}, 10000)`,
      ],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
      'lines',
      DEFAULT_LIMITS,
      undefined,
      { tap: rec, providerIsChild: true },
    )
    // An adapter that refuses the first frame stops reading and closes the child.
    await child.next()
    await new Promise((resolve) => setTimeout(resolve, 200))
    await child.close()
    const record = await rec.finalize(
      new AbortController().signal,
      rawOutputCutoff(performance.now() + 60_000),
    )
    // `t=` and the half secret form one unbroken token, cut whole.
    assert.ok(!record!.stderr.text.includes(secret.slice(0, 12)))
    assert.match(record!.stderr.text, /^\[raw-output: cut: 17 bytes\]$/)
  })

  for (const mode of ['normal', 'claude-api-error'] as const) {
    test(`a Claude VM ${mode === 'normal' ? 'finished' : 'failed'} turn whose final store read throws keeps its outcome`, async (t) => {
      const h = await harness(t)
      await h.useMode(mode)
      const host = {
        ...h.host,
        guestClaudeToken: 'sk-ant-oat01-throwingStoreCanary0123456789',
        claudeTokenDirectory: join(h.root, 'no-store'),
      }
      const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
      const error = await settle(
        runClaudeSession(
          host,
          selection('claude', 'subscription'),
          sessionTurn(h),
          h.cwd,
          h.env,
          signal(),
          sink,
        ),
      )
      assert.strictEqual(
        error === undefined ? 'finished' : codeOf(error),
        mode === 'normal' ? 'finished' : 'agent_turn_failed',
      )
      const record = await sink.take()
      assert.strictEqual(record?.incomplete, true)
      assert.ok(record!.stdout.text.length > 0)
    })
  }

  test('a child killed by a signal after writing half a secret keeps only a cut marker', async () => {
    const secret = 'opaque-signal-canary-0123456789abcdef'
    const rec = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [{ value: secret, label: 'SECRET_X' }],
    })
    const script = `process.stderr.write('note ${secret.slice(0, 16)}', () => process.kill(process.pid, 'SIGKILL'))`
    const { error, record } = await capture(script, { rec })
    assert.strictEqual(codeOf(error), 'agent_process_failed')
    assert.ok(!record!.stderr.text.includes(secret.slice(0, 12)))
    assert.match(record!.stderr.text, /^note \[raw-output: cut: 16 bytes\]$/)
  })

  test('a child that exits 1 after writing half a secret keeps only a cut marker', async () => {
    const secret = 'opaque-exit-canary-0123456789abcdef'
    const rec = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [{ value: secret, label: 'SECRET_X' }],
    })
    const script = `process.stderr.write('note ${secret.slice(0, 16)}', () => process.exit(1))`
    const { error, record } = await capture(script, { rec })
    assert.strictEqual(codeOf(error), 'agent_process_failed')
    assert.match(record!.stderr.text, /^note \[raw-output: cut: 16 bytes\]$/)
  })
})
