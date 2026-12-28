import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSelectionDto } from '@invimport/contracts'
import { deferred, testCleanup, type TestHooks } from '@invimport/test-kit'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import {
  deliveryLoop,
  runClaudeSession,
  runCodexSession,
  type SessionTurn,
} from '#/agents/session/session-adapters.ts'
import { TurnEnding, type TurnFailureSource } from './turn/turn-error.ts'
import { AgentChild } from '#/agents/child/child.ts'
import { INPUT_REFUSED_EXIT_WAIT_MS } from '#/agents/child/child-lifecycle.ts'
import { holdItemWrite, loggedBlocking as blockUntilLogged } from '#test/support/held-write.ts'

useSystemClock()

describe('session-effort', () => {
  const TOOLS = ['ask', 'fetch_evidence', 'propose', 'read_inbox', 'reply', 'status']

  /** The fake CLI, a stub app tool endpoint and a private session directory for one adapter. */
  async function harness(t: TestHooks) {
    const root = await mkdtemp(join(tmpdir(), 'session-effort-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const executable = join(root, 'provider.cjs')
    const source = await readFile(
      new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url),
      'utf8',
    )
    await writeFile(executable, '#!/usr/bin/env node\n' + source)
    await chmod(executable, 0o755)
    // Every app tool call succeeds with nothing to report.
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
    const log = join(root, 'events')
    const codexHome = join(root, 'codex-home')
    await mkdir(codexHome, { mode: 0o700 })
    return {
      cwd,
      host: { claudeExecutable: executable, codexExecutable: executable, stateRoot: root, env: {} },
      env: { PATH: process.env.PATH, CODEX_HOME: codexHome, OPENAI_API_KEY: 'test-key' },
      toolUrl: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
      useMode: (mode: string, extra: Record<string, unknown> = {}) =>
        writeFile(
          join(cwd, 'fake-session.json'),
          JSON.stringify({ mode, log, tools: TOOLS, ...extra }),
        ),
      /** Lets the fake CLI past the `released` wait for `name`. */
      release: (name: string) => writeFile(join(cwd, name), ''),
      logFile: log,
      events: async () =>
        (await readFile(log, 'utf8').catch(() => ''))
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
    }
  }

  type Harness = Awaited<ReturnType<typeof harness>>

  /** A turn that records what the adapter reported; `deliver` hands it one operator item. */
  function sessionTurn(
    h: Harness,
    { resume, deliver = false }: { resume?: string; deliver?: boolean } = {},
  ) {
    const reported = { started: [] as string[], efforts: [] as string[], order: [] as string[] }
    let pending = deliver
    const turn: SessionTurn = {
      instructions: 'Follow the app rules.',
      text: 'Opening text',
      resume,
      toolUrl: h.toolUrl,
      capability: 'test-capability',
      tools: TOOLS,
      nextDelivery: async () => {
        if (!pending) {
          return undefined
        }
        pending = false
        return { text: 'Operator item, sequence 1', seq: 1n }
      },
      onDelivered: () => {},
      onStarted: async ({ providerSessionId }) => {
        reported.started.push(providerSessionId)
        reported.order.push('started')
      },
      onEffortSent: async (effort) => {
        reported.efforts.push(effort)
        reported.order.push('effort')
      },
    }
    return { turn, reported }
  }

  const claude = (effort?: string): AgentSelectionDto => ({
    provider: 'claude',
    authentication: 'subscription',
    model: 'claude-opus-5-5',
    ...(effort ? { effort } : {}),
  })
  const codex = (effort?: string): AgentSelectionDto => ({
    provider: 'codex',
    authentication: 'api_key',
    model: 'gpt-6.2-sol',
    ...(effort ? { effort } : {}),
  })

  const signal = () => AbortSignal.timeout(20_000)

  for (const mode of ['claude-key-refused', 'codex-key-refused', 'codex-http-refused']) {
    test(mode + ' requires login on the selected API key route', async (t) => {
      const h = await harness(t)
      await h.useMode(mode)
      const { turn } = sessionTurn(h)
      const running = mode.startsWith('claude')
        ? runClaudeSession(
            h.host,
            { ...claude(), authentication: 'api_key' },
            turn,
            h.cwd,
            { PATH: h.env.PATH, ANTHROPIC_API_KEY: 'test' },
            signal(),
          )
        : runCodexSession(h.host, codex(), turn, h.cwd, h.env, signal())
      await expect(running).rejects.toMatchObject({ code: 'agent_login_required' })
    })
  }

  test('a Claude turn passes the sealed effort on fresh and resumed turns, and reports it', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const fresh = sessionTurn(h)
    await runClaudeSession(h.host, claude('high'), fresh.turn, h.cwd, h.env, signal())
    const resumed = sessionTurn(h, { resume: fresh.reported.started[0] })
    await runClaudeSession(h.host, claude('high'), resumed.turn, h.cwd, h.env, signal())
    const args = (await h.events()).filter((event) => event.event === 'claude-args')
    assert.deepEqual(args, [
      { event: 'claude-args', model: 'claude-opus-5-5', effort: 'high' },
      {
        event: 'claude-args',
        model: 'claude-opus-5-5',
        effort: 'high',
        resume: fresh.reported.started[0],
      },
    ])
    assert.deepEqual(fresh.reported.efforts, ['high'])
    assert.deepEqual(resumed.reported.efforts, ['high'])
  })

  test('a Claude turn on Default passes no effort and reports none', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const fresh = sessionTurn(h)
    await runClaudeSession(h.host, claude(), fresh.turn, h.cwd, h.env, signal())
    const resumed = sessionTurn(h, { resume: fresh.reported.started[0] })
    await runClaudeSession(h.host, claude(), resumed.turn, h.cwd, h.env, signal())
    const args = (await h.events()).filter((event) => event.event === 'claude-args')
    assert.strictEqual(args.length, 2)
    assert.ok(args.every((event) => !('effort' in event)))
    assert.deepEqual([...fresh.reported.efforts, ...resumed.reported.efforts], [])
  })

  test('every Codex turn/start carries the sealed effort, and neither thread/start nor turn/steer does', async (t) => {
    const h = await harness(t)
    await h.useMode('deliver')
    const fresh = sessionTurn(h, { deliver: true })
    await runCodexSession(h.host, codex('xhigh'), fresh.turn, h.cwd, h.env, signal())
    await h.useMode('normal')
    const resumed = sessionTurn(h, { resume: fresh.reported.started[0] })
    await runCodexSession(h.host, codex('xhigh'), resumed.turn, h.cwd, h.env, signal())
    const events = await h.events()
    const starts = events.filter((event) => event.event === 'turn-start')
    assert.strictEqual(starts.length, 2)
    assert.ok(starts.every((event) => event.effort === 'xhigh'))
    const threadStart = events.find((event) => event.event === 'thread-start')
    assert.ok(threadStart && !(threadStart.keys as string[]).includes('effort'))
    const steer = events.find((event) => event.event === 'steer')
    assert.ok(steer, JSON.stringify(events))
    assert.ok(!(steer.keys as string[]).includes('effort'))
    assert.ok(events.some((event) => event.event === 'resume'))
    // Reported once per turn, after the start it follows.
    assert.deepEqual(fresh.reported.order, ['started', 'effort'])
    assert.deepEqual(resumed.reported.efforts, ['xhigh'])
  })

  test('a Codex turn on Default sends no effort field and reports none', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const fresh = sessionTurn(h)
    await runCodexSession(h.host, codex(), fresh.turn, h.cwd, h.env, signal())
    const resumed = sessionTurn(h, { resume: fresh.reported.started[0] })
    await runCodexSession(h.host, codex(), resumed.turn, h.cwd, h.env, signal())
    const starts = (await h.events()).filter((event) => event.event === 'turn-start')
    assert.strictEqual(starts.length, 2)
    assert.ok(starts.every((event) => !(event.keys as string[]).includes('effort')))
    assert.deepEqual([...fresh.reported.efforts, ...resumed.reported.efforts], [])
  })

  test('a Codex turn that fails after its start is reported never sends turn/start or reports an effort', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const { turn, reported } = sessionTurn(h)
    turn.onStarted = async () => {
      reported.order.push('started')
      throw new Error('start_not_recorded')
    }
    await expect(
      runCodexSession(h.host, codex('high'), turn, h.cwd, h.env, signal()),
    ).rejects.toThrow(/start_not_recorded/)
    assert.ok(!(await h.events()).some((event) => event.event === 'turn-start'))
    assert.deepEqual(reported.order, ['started'])
  })

  // Each place a gated send can fail. Once the opening is written, every report is still made.
  for (const [provider, run, selection, reports] of [
    ['claude', runClaudeSession, claude, ['effort']],
    ['codex', runCodexSession, codex, ['effort', 'started']],
  ] as const) {
    for (const [failing, expected] of [
      ['gate_refused', []],
      ['gate_commit_lost', reports],
      ['effort', reports],
      ...(provider === 'codex' ? ([['started', reports]] as const) : []),
    ] as const) {
      test(`${provider}: a gated turn whose ${failing} fails reports ${expected.join(' and ') || 'nothing'}`, async (t) => {
        const own = ownedResources(t)
        const h = await harness(t)
        await h.useMode('normal')
        const { turn, reported } = sessionTurn(h)
        const { onEffortSent, onStarted } = turn

        const failAt = (step: string) => {
          if (step === failing) {
            throw new Error(`${step}_failed`)
          }
        }

        const gated: SessionTurn = {
          ...turn,
          sendGate: async (send) => {
            failAt('gate_refused')
            await send()
            failAt('gate_commit_lost')
          },
          onEffortSent: async (effort) => {
            await onEffortSent(effort)
            failAt('effort')
          },
          onStarted: async (started) => {
            await onStarted(started)
            failAt('started')
          },
        }
        await expect(
          ownedTask(own, (stop) =>
            run(h.host, selection('high'), gated, h.cwd, h.env, AbortSignal.any([stop, signal()])),
          ),
        ).rejects.toThrow(`${failing}_failed`)
        assert.deepEqual(reported.order, [...expected])
      })
    }
  }

  test("an effort the model refuses is still sent as saved, and the provider's refusal ends the turn", async (t) => {
    const h = await harness(t)
    await h.useMode('refuse-effort')
    const { turn, reported } = sessionTurn(h)
    await expect(
      runCodexSession(h.host, codex('ultra'), turn, h.cwd, h.env, signal()),
    ).rejects.toThrow(/agent_request_refused/)
    const starts = (await h.events()).filter((event) => event.event === 'turn-start')
    // Sent once, as saved: no retry without it or with another level.
    assert.deepEqual(
      starts.map((event) => event.effort),
      ['ultra'],
    )
    assert.deepEqual(reported.efforts, ['ultra'])
  })

  /** An out-of-memory kill count that rises after its first read, as a killed CLI's container. */
  function risingOomKills() {
    const counter = { reads: 0, read: () => (counter.reads++ === 0 ? 0 : 1) }
    return counter
  }

  test('a Claude CLI the kernel kills for memory fails the turn as memory exhaustion', async (t) => {
    const h = await harness(t)
    await h.useMode('oom-kill')
    const oomKills = risingOomKills()
    const host = { ...h.host, containerOomKills: oomKills.read }
    await expect(
      runClaudeSession(host, claude(), sessionTurn(h).turn, h.cwd, h.env, signal()),
    ).rejects.toThrow(/agent_memory_exhausted/)
    assert.strictEqual(oomKills.reads, 2)
    // Without a count, as on a host, the same exit stays a process failure.
    await expect(
      runClaudeSession(h.host, claude(), sessionTurn(h).turn, h.cwd, h.env, signal()),
    ).rejects.toThrow(/agent_process_failed/)
  })

  test('a failure the turn already had is kept when the kernel then kills the CLI', async (t) => {
    const h = await harness(t)
    await h.useMode('oversize-then-oom')
    const oomKills = risingOomKills()
    const host = { ...h.host, containerOomKills: oomKills.read }
    await expect(
      runClaudeSession(host, claude(), sessionTurn(h).turn, h.cwd, h.env, signal()),
    ).rejects.toThrow(/agent_frame_capacity/)
    // The second read is the kernel's kill, at the CLI's exit, not the app's escalation.
    assert.strictEqual(oomKills.reads, 2)
  })

  /** A turn whose inbox poll fails once the CLI has closed its input. */
  function pollFailsAfterInputClosed(h: Harness) {
    const { turn } = sessionTurn(h)
    turn.nextDelivery = async () => {
      const deadline = Date.now() + 5000
      while (!(await h.events()).some((event) => event.event === 'stdin-closed')) {
        if (Date.now() > deadline) {
          throw new Error('fixture_never_closed_input')
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      throw new Error('inbox_unavailable')
    }
    return turn
  }

  test('an inbox poll that fails keeps its delivery failure even when the CLI is then killed for memory', async (t) => {
    const h = await harness(t)
    await h.useMode('oom-on-delivery')
    const oomKills = risingOomKills()
    const host = { ...h.host, containerOomKills: oomKills.read }
    await expect(
      runClaudeSession(host, claude(), pollFailsAfterInputClosed(h), h.cwd, h.env, signal()),
    ).rejects.toThrow(/agent_delivery_failed/)
    // The CLI was killed for memory, so only the poll's origin kept the delivery failure.
    assert.strictEqual(oomKills.reads, 2)
    assert.ok((await h.events()).some((event) => event.event === 'sigterm'))
  })

  test('the delivery loop starts no poll once the provider has finished', async () => {
    let polls = 0
    let finished = false
    const stop = deliveryLoop(
      {
        nextDelivery: async () => {
          polls++
          // The CLI exits while this poll is under way.
          finished = true
          return undefined
        },
        onDelivered: () => {},
      },
      async () => true,
      AbortSignal.timeout(20_000),
      () => assert.fail('no failure expected'),
      () => finished,
    )
    // Longer than the loop's poll interval.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await stop()
    assert.strictEqual(polls, 1)
  })

  /*
   * The order of a turn's end against its delivery. Each test forces its order: the fake CLI waits
   * on a file the test creates, and the test holds the inbox read until a `WatchedEnding` hook or
   * the CLI's log says the turn has reached the point the case needs. Marked RED where today's
   * adapters gave another result, characterization where they already gave this one.
   */

  /** A `TurnEnding` that tells the test when the adapter records into it. */
  class WatchedEnding extends TurnEnding {
    onRecord: (source: TurnFailureSource) => void = () => {}
    onSucceed: () => void = () => {}
    onRefusedWrite: () => void = () => {}

    override record(source: TurnFailureSource, error: unknown) {
      const first = this.first === undefined
      super.record(source, error)
      if (first) {
        this.onRecord(source)
      }
    }

    override succeed() {
      super.succeed()
      this.onSucceed()
    }

    override noteRefusedWrite() {
      super.noteRefusedWrite()
      this.onRefusedWrite()
    }
  }

  /**
   * A turn whose first inbox read the test holds: `reject` fails it, `item` hands out one operator
   * item instead. Later reads find nothing. `delivered` lists what the CLI accepted.
   */
  function heldTurn(h: Harness) {
    const { turn } = sessionTurn(h)
    const delivered: bigint[] = []
    const polled = deferred<void>()
    const held = deferred<{ text: string; seq: bigint } | undefined>()
    let polls = 0
    turn.nextDelivery = () => {
      polls += 1
      if (polls > 1) {
        return Promise.resolve(undefined)
      }
      polled.resolve()
      return held.promise
    }
    turn.onDelivered = (seq) => delivered.push(seq)
    return {
      turn,
      delivered,
      polled: polled.promise,
      reject: () => held.reject(new Error('inbox_unavailable')),
      item: (text: string) => held.resolve({ text, seq: 1n }),
      none: () => held.resolve(undefined),
      polls: () => polls,
    }
  }

  /** The CLI process of each `AgentChild` the test's turns start, in order. */
  function childProcesses(t: TestHooks) {
    const original = AgentChild.prototype.send
    const started: ChildProcess[] = []
    testCleanup(t).after(() => {
      AgentChild.prototype.send = original
    })
    AgentChild.prototype.send = function (this: AgentChild, frame, options) {
      const process = (this as unknown as { child: ChildProcess }).child
      if (!started.includes(process)) {
        started.push(process)
      }
      return original.call(this, frame, options)
    }
    return started
  }

  /** How a CLI process ended, or `timeout` if it hasn't within five seconds. */
  async function exitOf(process: ChildProcess) {
    if (process.exitCode !== null || process.signalCode !== null) {
      return { code: process.exitCode, signal: process.signalCode }
    }
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5000))
    const exited = once(process, 'exit').then(([code, signal]) => ({ code, signal }))
    return Promise.race([exited, timeout])
  }

  /** Waits for the fake CLI to log `name`; fails rather than waits forever. */
  async function logged(h: Harness, name: string) {
    const deadline = Date.now() + 10_000
    while (!(await h.events()).some((event) => event.event === name)) {
      if (Date.now() > deadline) {
        throw new Error(`fixture_never_logged_${name}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  /** The same, without yielding to the event loop, so nothing the CLI wrote is read meanwhile. */
  const loggedBlocking = (h: Harness, name: string) => blockUntilLogged(h.logFile, name)

  /**
   * Holds what the adapter's reads report once the child has failed, until `release`, so the body
   * hasn't observed the failure when the test acts.
   */
  function holdChildFailures(t: TestHooks) {
    const original = AgentChild.prototype.next
    const gate = deferred<void>()
    testCleanup(t).after(() => {
      AgentChild.prototype.next = original
    })
    AgentChild.prototype.next = async function (this: AgentChild) {
      try {
        return await original.call(this)
      } catch (error) {
        await gate.promise
        throw error
      }
    }
    return { release: () => gate.resolve() }
  }

  /**
   * Plays the kernel's out-of-memory kill: SIGKILLs the CLI in the same step in which its child
   * learns that it refused the operator's write.
   */
  function killOnRefusedWrite(t: TestHooks) {
    const prototype = AgentChild.prototype as unknown as { apply(event: unknown): void }
    const original = prototype.apply
    testCleanup(t).after(() => {
      prototype.apply = original
    })
    prototype.apply = function (this: AgentChild, event: unknown) {
      original.call(this, event)
      if ((event as { kind: string }).kind === 'inputRefused') {
        ;(this as unknown as { child: ChildProcess }).child.kill('SIGKILL')
      }
    }
  }

  /** A valid operator item, within the chat route's 4,096 characters. */
  const ITEM = 'Operator item: the back label reads 1k ohm.'

  /** Runs one adapter with a watched ending. */
  function run(
    provider: 'claude' | 'codex',
    h: Harness,
    turn: SessionTurn,
    ending: TurnEnding,
    host: Harness['host'] = h.host,
    external: AbortSignal = signal(),
  ) {
    return provider === 'claude'
      ? runClaudeSession(host, claude(), turn, h.cwd, h.env, external, undefined, ending)
      : runCodexSession(host, codex(), turn, h.cwd, h.env, external, undefined, ending)
  }

  const code = (error: unknown) => (error as NativeSessionError).code

  /** Runs `body` once a later turn of the event loop comes, after the adapter's current step. */
  const later = (body: () => unknown) => setImmediate(() => void body())

  for (const provider of ['claude', 'codex'] as const) {
    test(`${provider}: the provider's failure comes first, then a failing inbox read (characterization)`, async (t) => {
      const h = await harness(t)
      await h.useMode(provider === 'claude' ? 'claude-api-error' : 'codex-context-error')
      const held = heldTurn(h)
      const ending = new WatchedEnding()
      ending.onRecord = (source) => {
        assert.strictEqual(source, 'provider')
        later(held.reject)
      }
      const error = await run(provider, h, held.turn, ending).then(
        () => assert.fail('the turn failed'),
        (failure: unknown) => failure,
      )
      assert.strictEqual(code(error), 'agent_turn_failed')
      assert.strictEqual(
        (error as NativeSessionError).providerError?.kind,
        provider === 'claude' ? 'invalid_request' : 'contextWindowExceeded',
      )
    })

    test(`${provider}: a CLI that ends without a result keeps agent_result_missing over a later failing inbox read (characterization)`, async (t) => {
      const h = await harness(t)
      await h.useMode('no-result')
      const held = heldTurn(h)
      void held.polled.then(() => h.release('release-exit'))
      const ending = new WatchedEnding()
      ending.onRecord = (source) => {
        assert.strictEqual(source, 'body')
        later(held.reject)
      }
      await expect(run(provider, h, held.turn, ending)).rejects.toThrow(/agent_result_missing/)
    })

    test(`${provider}: an inbox read that fails while the success is still unread fails the delivery (characterization)`, async (t) => {
      const h = await harness(t)
      await h.useMode('result-on-release')
      const { turn } = sessionTurn(h)
      turn.nextDelivery = async () => {
        // The CLI writes its success, and this read fails before the app reads that output.
        writeFileSync(join(h.cwd, 'release-result'), '')
        loggedBlocking(h, 'result-written')
        throw new Error('inbox_unavailable')
      }
      const ending = new WatchedEnding()
      await expect(run(provider, h, turn, ending)).rejects.toThrow(/agent_delivery_failed/)
      assert.strictEqual(ending.first?.source, 'delivery')
      assert.strictEqual(ending.succeeded, false)
    })

    test(`${provider}: a turn cancelled while its inbox read fails ends as cancelled (characterization)`, async (t) => {
      const h = await harness(t)
      await h.useMode('open-turn')
      const held = heldTurn(h)
      const cancel = new AbortController()
      void held.polled.then(() => {
        cancel.abort()
        later(held.reject)
      })
      const ending = new WatchedEnding()
      await expect(run(provider, h, held.turn, ending, h.host, cancel.signal)).rejects.toThrow(
        /agent_cancelled/,
      )
      // The runner's cancellation then decides how the session settles.
      assert.notStrictEqual(ending.first?.source, 'delivery')
    })
  }

  test('claude: a success, then an inbox read that fails during the drain, is a successful turn (RED)', async (t) => {
    const h = await harness(t)
    await h.useMode('normal')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    ending.onSucceed = () => later(held.reject)
    await run('claude', h, held.turn, ending)
    assert.strictEqual(ending.lateDelivery, true)
    assert.strictEqual(ending.first, undefined)
    // The item the read would have handed out stays pending.
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a refusal in a frame after the success still fails the turn (characterization)', async (t) => {
    const h = await harness(t)
    await h.useMode('refuse-after-success')
    const ending = new WatchedEnding()
    await expect(run('claude', h, sessionTurn(h).turn, ending)).rejects.toThrow(
      /agent_tool_refused/,
    )
    assert.strictEqual(ending.first?.source, 'provider')
  })

  test('claude: a refusal after the success is kept when an inbox read fails between them (RED)', async (t) => {
    const h = await harness(t)
    await h.useMode('refuse-after-success')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    ending.onSucceed = () => later(held.reject)
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_tool_refused/)
    assert.strictEqual(ending.lateDelivery, true)
  })

  test('claude: a refusal the CLI writes after a success and a refused write is read, and fails the turn', async (t) => {
    const h = await harness(t)
    await h.useMode('output-after-refused-write')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    ending.onRefusedWrite = () => later(() => h.release('release-results'))
    void held.polled.then(async () => {
      await logged(h, 'stdin-closed')
      held.item(ITEM)
    })
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_tool_refused/)
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.succeeded, true)
    assert.strictEqual(ending.first?.source, 'provider')
    assert.deepEqual(held.delivered, [])
  })

  /*
   * How a Claude turn ends after the CLI refused an operator item: as it would have without the
   * write. Each case confirms the refusal before the CLI writes its last frame or exits.
   */

  /** Hands the CLI `ITEM` once it has closed its input, and lets it end once it has refused it. */
  function refusedItem(h: Harness, ending: WatchedEnding) {
    const held = heldTurn(h)
    ending.onRefusedWrite = () => later(() => h.release('release-end'))
    void held.polled.then(async () => {
      await logged(h, 'stdin-closed')
      held.item(ITEM)
    })
    return held
  }

  test('claude: a success the CLI writes after refusing an item, then a clean exit, is a successful turn', async (t) => {
    const h = await harness(t)
    await h.useMode('after-refused-write', { then: 'success' })
    const ending = new WatchedEnding()
    const held = refusedItem(h, ending)
    await run('claude', h, held.turn, ending)
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.succeeded, true)
    assert.strictEqual(ending.first, undefined)
    assert.strictEqual(ending.lateDelivery, false)
    // Not acknowledged, so it stays pending.
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a failed exit after refusing an item is the process failure', async (t) => {
    const h = await harness(t)
    await h.useMode('after-refused-write', { then: 'crash' })
    const ending = new WatchedEnding()
    const held = refusedItem(h, ending)
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_process_failed/)
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.first?.source, 'child')
    assert.deepEqual(held.delivered, [])
  })

  test('claude: an authentication error written after refusing an item wins over a memory kill', async (t) => {
    const h = await harness(t)
    await h.useMode('after-refused-write', { then: 'login-then-kill' })
    const oomKills = risingOomKills()
    // A subscription turn in the guest, whose own token the CLI signs in with.
    const host = {
      ...h.host,
      containerOomKills: oomKills.read,
      guestClaudeToken: 'synthetic-only',
    } as Harness['host']
    const ending = new WatchedEnding()
    const held = refusedItem(h, ending)
    await expect(run('claude', h, held.turn, ending, host)).rejects.toThrow(/agent_login_required/)
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.first?.source, 'provider')
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a CLI that keeps running after refusing an item fails the delivery once the wait passes', async (t) => {
    const h = await harness(t)
    await h.useMode('input-closed')
    const ending = new WatchedEnding()
    const held = refusedItem(h, ending)
    let refusedAt = 0
    ending.onRefusedWrite = () => (refusedAt = performance.now())
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_delivery_failed/)
    assert.ok(performance.now() - refusedAt >= INPUT_REFUSED_EXIT_WAIT_MS)
    assert.strictEqual(ending.first?.source, 'child')
    // The wait is longer than the poll interval, and no other item was asked for in it.
    assert.strictEqual(held.polls(), 1)
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a turn cancelled while it waits for the exit after a refused item is cancelled', async (t) => {
    const h = await harness(t)
    await h.useMode('input-closed')
    const cancel = new AbortController()
    const ending = new WatchedEnding()
    const held = refusedItem(h, ending)
    ending.onRefusedWrite = () => later(() => cancel.abort())
    await expect(run('claude', h, held.turn, ending, h.host, cancel.signal)).rejects.toThrow(
      /agent_cancelled/,
    )
    assert.deepEqual(held.delivered, [])
  })

  test('claude: an item handed out as the CLI exits is never written', async (t) => {
    const h = await harness(t)
    await h.useMode('no-result')
    const children = childProcesses(t)
    const held = heldTurn(h)
    let written = 0
    holdItemWrite(t, ITEM, () => (written += 1))
    void held.polled.then(async () => {
      // In the exit's own step: the output hasn't closed, so delivery is still running.
      children[0].once('exit', () => held.item(ITEM))
      await h.release('release-exit')
    })
    const ending = new WatchedEnding()
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_result_missing/)
    assert.strictEqual(written, 0)
    assert.strictEqual(ending.refusedWrite, false)
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a write refused after the success, once delivery stopped, leaves a successful turn', async (t) => {
    const h = await harness(t)
    await h.useMode('stop-wins')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    holdItemWrite(t, ITEM, () => later(() => h.release('release-result')))
    void held.polled.then(() => held.item(ITEM))
    // The CLI closes its input before stopping delivery wins, so the held write is refused after.
    ending.onSucceed = () => {
      writeFileSync(join(h.cwd, 'release-refusal'), '')
      loggedBlocking(h, 'stdin-closed')
    }
    ending.onRefusedWrite = () => later(() => h.release('release-exit'))
    await run('claude', h, held.turn, ending)
    // The write settled only after stopping had won: the loop never saw it.
    assert.strictEqual(ending.lateDelivery, false)
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.succeeded, true)
    assert.deepEqual(held.delivered, [])
  })

  test('claude: a child failure while the inbox read is in flight is the child failure (characterization)', async (t) => {
    // The real child wakes its reader in the step that records the failure, so the body reads it
    // first here; the test below holds that read to force the other order.
    const h = await harness(t)
    await h.useMode('oversize-on-release')
    const held = heldTurn(h)
    void held.polled.then(async () => {
      await h.release('release-oversize')
      await logged(h, 'sigterm')
      held.reject()
    })
    await expect(run('claude', h, held.turn, new WatchedEnding())).rejects.toThrow(
      /agent_frame_capacity/,
    )
  })

  test('codex: a completion buffered before the start reply never masks it (characterization)', async (t) => {
    for (const early of ['completed', 'failed', 'error']) {
      for (const [startReply, expected] of [
        ['refused', 'agent_request_refused'],
        ['no-turn-id', 'agent_protocol_invalid'],
        ['no-turn', 'agent_protocol_invalid'],
      ]) {
        const h = await harness(t)
        await h.useMode('normal', { early, startReply })
        const ending = new WatchedEnding()
        await expect(
          run('codex', h, sessionTurn(h).turn, ending),
          `${early} before a ${startReply} start`,
        ).rejects.toThrow(new RegExp(expected))
        assert.strictEqual(ending.first?.source, 'provider')
      }
    }
  })

  test('codex: a steer refused before the completion fails the delivery (RED)', async (t) => {
    const h = await harness(t)
    await h.useMode('steer-refused')
    const held = heldTurn(h)
    void held.polled.then(async () => {
      await logged(h, 'stdin-closed')
      held.item('Operator item, sequence 1')
    })
    const ending = new WatchedEnding()
    await expect(run('codex', h, held.turn, ending)).rejects.toThrow(/agent_delivery_failed/)
    assert.strictEqual(ending.refusedWrite, true)
  })

  test('codex: a steer refused during teardown after the success leaves a successful turn (characterization)', async (t) => {
    const h = await harness(t)
    await h.useMode('steer-refused-in-teardown')
    const held = heldTurn(h)
    holdItemWrite(t, ITEM, () => later(() => h.release('release-result')))
    void held.polled.then(() => held.item(ITEM))
    const ending = new WatchedEnding()
    // The CLI closes its input after the completion, so teardown's flush of the steer is refused.
    ending.onSucceed = () => {
      writeFileSync(join(h.cwd, 'release-close'), '')
      loggedBlocking(h, 'stdin-closed')
    }
    await run('codex', h, held.turn, ending)
    await logged(h, 'sigterm')
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.succeeded, true)
    assert.strictEqual(ending.first, undefined)
    assert.deepEqual(held.delivered, [])
  })

  test('codex: an inbox read that fails during teardown after the success leaves a successful turn (characterization)', async (t) => {
    const h = await harness(t)
    await h.useMode('success-then-oversize')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    // The child records its failure during teardown, then the read stopping waits on fails.
    ending.onSucceed = () =>
      later(async () => {
        await h.release('release-oversize')
        await logged(h, 'sigterm')
        held.reject()
      })
    await run('codex', h, held.turn, ending)
    assert.strictEqual(ending.lateDelivery, true)
    assert.strictEqual(ending.first, undefined)
  })

  test('claude: the drain still reads a child failure after the success when an inbox read fails (RED)', async (t) => {
    const h = await harness(t)
    await h.useMode('success-then-oversize')
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    ending.onSucceed = () =>
      later(async () => {
        await h.release('release-oversize')
        await logged(h, 'sigterm')
        held.reject()
      })
    await expect(run('claude', h, held.turn, ending)).rejects.toThrow(/agent_frame_capacity/)
    assert.strictEqual(ending.lateDelivery, true)
    assert.strictEqual(ending.first?.source, 'child')
  })

  for (const provider of ['claude', 'codex'] as const) {
    test(`${provider}: a child failure while the inbox read is in flight is read fresh when the read fails (RED)`, async (t) => {
      const h = await harness(t)
      await h.useMode('oversize-on-release')
      const held = heldTurn(h)
      const body = holdChildFailures(t)
      void held.polled.then(async () => {
        await h.release('release-oversize')
        // The app's SIGTERM follows the child's failure, which the body hasn't been told of.
        await logged(h, 'sigterm')
        held.reject()
        later(body.release)
      })
      const ending = new WatchedEnding()
      await expect(run(provider, h, held.turn, ending)).rejects.toThrow(/agent_frame_capacity/)
      assert.strictEqual(ending.first?.source, 'child')
    })

    test(`${provider}: a turn callback that rejects with undefined still fails the turn`, async (t) => {
      const h = await harness(t)
      await h.useMode('normal')
      const { turn } = sessionTurn(h)
      turn.onStarted = () => Promise.reject(undefined)
      const ending = new WatchedEnding()
      let settled = 'resolved'
      await run(provider, h, turn, ending).catch((error: unknown) => {
        settled = error === undefined ? 'rejected with undefined' : String(error)
      })
      assert.strictEqual(settled, 'rejected with undefined')
      assert.strictEqual(ending.first?.source, 'body')
    })
  }

  test('claude: a refused write, then the kernel killing the CLI for memory, is memory exhaustion', async (t) => {
    const h = await harness(t)
    await h.useMode('refused-write-then-oom')
    killOnRefusedWrite(t)
    const oomKills = risingOomKills()
    const host = { ...h.host, containerOomKills: oomKills.read }
    const held = heldTurn(h)
    void held.polled.then(async () => {
      await logged(h, 'stdin-closed')
      held.item(ITEM)
    })
    const ending = new WatchedEnding()
    await expect(run('claude', h, held.turn, ending, host)).rejects.toThrow(
      /agent_memory_exhausted/,
    )
    // The write was refused first, and the CLI's exit was the kernel's kill.
    assert.strictEqual(ending.refusedWrite, true)
    assert.strictEqual(ending.first?.source, 'child')
    assert.strictEqual(code(ending.first?.error), 'agent_memory_exhausted')
    assert.strictEqual(oomKills.reads, 2)
    assert.deepEqual(held.delivered, [])
  })

  for (const provider of ['claude', 'codex'] as const) {
    test(`${provider}: a refused write the delivery handles before the turn reads the closed input fails the delivery (characterization)`, async (t) => {
      const h = await harness(t)
      await h.useMode('input-closed')
      const held = heldTurn(h)
      const body = holdChildFailures(t)
      void held.polled.then(async () => {
        await logged(h, 'stdin-closed')
        held.item(ITEM)
        // The app's SIGTERM follows the refused write, which the delivery has handled by then.
        await logged(h, 'sigterm')
        body.release()
      })
      const ending = new WatchedEnding()
      await expect(run(provider, h, held.turn, ending)).rejects.toThrow(/agent_delivery_failed/)
      assert.strictEqual(ending.refusedWrite, true)
    })
  }

  test('claude: a non-zero exit after the success is still read by the drain (characterization)', async (t) => {
    const h = await harness(t)
    await h.useMode('success-then-crash')
    const ending = new WatchedEnding()
    ending.onSucceed = () => later(() => h.release('release-crash'))
    await expect(run('claude', h, sessionTurn(h).turn, ending)).rejects.toThrow(
      /agent_process_failed/,
    )
    assert.strictEqual(ending.succeeded, true)
  })

  test('claude: a turn the CLI starts after its result for a queued item is read to its own result', async (t) => {
    const h = await harness(t)
    await h.useMode('later-turn', { deliver: true })
    const { turn } = sessionTurn(h, { deliver: true })
    const delivered: bigint[] = []
    turn.onDelivered = (seq) => delivered.push(seq)
    const ending = new WatchedEnding()
    await run('claude', h, turn, ending)
    assert.strictEqual(ending.first, undefined)
    assert.deepEqual(delivered, [1n])
    const answered = (await h.events()).find((event) => event.event === 'later-turn')
    assert.strictEqual(answered?.item, 'Operator item, sequence 1')
  })

  for (const [name, settings, refusal] of [
    ['another tool', { laterInit: { tools: ['mcp__intake__status'] } }, 'agent_tool_refused'],
    [
      'a failed tool server',
      { laterInit: { mcp_servers: [{ name: 'intake', status: 'failed' }] } },
      'agent_tool_refused',
    ],
    ['another session', { laterInit: { session_id: 'another-session' } }, 'agent_protocol_invalid'],
    ['another model', { laterInit: { model: 'another-model' } }, 'agent_protocol_invalid'],
    ['a refused tool call', { laterTurn: 'refuse' }, 'agent_tool_refused'],
    ['a failed result', { laterTurn: 'error' }, 'agent_turn_failed'],
    ['no result', { laterTurn: 'no-result' }, 'agent_result_missing'],
  ] as const) {
    test(`claude: a turn the CLI starts after its result with ${name} fails the turn`, async (t) => {
      const h = await harness(t)
      await h.useMode('later-turn', settings)
      const ending = new WatchedEnding()
      const error = await run('claude', h, sessionTurn(h).turn, ending).then(
        () => assert.fail('the turn failed'),
        (failure: unknown) => failure,
      )
      assert.strictEqual(code(error), refusal)
      assert.strictEqual(ending.succeeded, true)
      assert.ok((await h.events()).some((event) => event.event === 'later-turn'))
    })
  }

  test('claude: a turn the CLI starts after its result on another key source fails the turn', async (t) => {
    const h = await harness(t)
    await h.useMode('later-turn', {
      apiKeySource: 'ANTHROPIC_API_KEY',
      laterInit: { apiKeySource: 'none' },
    })
    const ending = new WatchedEnding()
    const running = runClaudeSession(
      h.host,
      { ...claude(), authentication: 'api_key' },
      sessionTurn(h).turn,
      h.cwd,
      h.env,
      signal(),
      undefined,
      ending,
    )
    await expect(running).rejects.toThrow(/agent_policy_refused/)
    assert.strictEqual(ending.succeeded, true)
  })

  test('codex: a non-zero exit after the completion leaves a successful turn (characterization)', async (t) => {
    const h = await harness(t)
    await h.useMode('success-then-crash')
    const children = childProcesses(t)
    const held = heldTurn(h)
    const ending = new WatchedEnding()
    let exit: Awaited<ReturnType<typeof exitOf>> | undefined
    // Teardown waits on the held read, so the CLI's own exit comes before the app can stop it.
    ending.onSucceed = () =>
      later(async () => {
        await h.release('release-crash')
        exit = await exitOf(children[0])
        held.none()
      })
    await run('codex', h, held.turn, ending)
    assert.deepEqual(exit, { code: 3, signal: null })
    assert.strictEqual(ending.succeeded, true)
    assert.strictEqual(ending.first, undefined)
  })
})
