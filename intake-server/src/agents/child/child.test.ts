import { manualClock, useClock } from '#test/support/clocks.ts'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { TestHooks } from '@invimport/test-kit'
import { AgentChild } from './child.ts'
import { INPUT_REFUSED_EXIT_WAIT_MS } from './child-lifecycle.ts'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn }))

describe('agent-child', () => {
  /**
   * How `AgentChild` reports a refused write to its lifecycle, on a scripted process and clock, so
   * each of the refusal's two notifications can come first. A real process always runs the write's
   * callback before the input's `error` event (`child.lifecycle.functional.test.ts`).
   */

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** A process whose writes settle, and whose events arrive, only when the test says so. */
  function scripted(t: TestHooks) {
    const clock = manualClock()
    useClock(t, clock.clock)
    const signals: string[] = []
    vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      signals.push(String(signal))
      return true
    })
    const writes: ((error?: Error) => void)[] = []
    const stdin = Object.assign(new EventEmitter(), {
      write: (_text: string, callback: (error?: Error) => void) => writes.push(callback),
    })
    const stdout = new PassThrough()
    const cli = Object.assign(new EventEmitter(), {
      pid: 4242,
      stdin,
      stdout,
      stderr: new PassThrough(),
    })
    spawn.mockReturnValue(cli as unknown as ChildProcess)
    const child = new AgentChild('cli', [], '/', {}, new AbortController().signal)
    return {
      child,
      clock,
      signals,
      writes,
      inputError: () => stdin.emit('error', new Error('EPIPE')),
      print: (value: unknown) => stdout.emit('data', Buffer.from(JSON.stringify(value) + '\n')),
      end: (code: number) => {
        cli.emit('exit', code, null)
        cli.emit('close', code)
      },
    }
  }

  const AWAIT_EXIT = { onRefusal: 'awaitExit' } as const
  const REFUSED = new Error('EPIPE')

  test('a write the CLI takes resolves and changes nothing', async (t) => {
    const cli = scripted(t)
    const sending = cli.child.send({ a: 1 }, AWAIT_EXIT)
    cli.writes[0]()
    await sending
    cli.end(0)
    assert.strictEqual(await cli.child.next(), undefined)
    assert.strictEqual(cli.child.failure, undefined)
  })

  for (const order of ['callback first', 'error event first'] as const) {
    test(`a refused write that waits keeps the output, with the ${order}`, async (t) => {
      const cli = scripted(t)
      const sending = cli.child.send({ a: 1 }, AWAIT_EXIT)
      const refused = expect(sending).rejects.toThrow(/agent_input_closed/)
      if (order === 'callback first') {
        cli.writes[0](REFUSED)
        cli.inputError()
      } else {
        cli.inputError()
        cli.writes[0](REFUSED)
      }
      await refused
      cli.print({ type: 'result' })
      assert.deepEqual(await cli.child.next(), { type: 'result' })
      await expect(cli.child.send({ b: 2 }, AWAIT_EXIT)).rejects.toThrow(/agent_input_closed/)
      assert.strictEqual(cli.writes.length, 1, 'nothing more is written')
      cli.end(0)
      assert.strictEqual(await cli.child.next(), undefined)
      // The exit ended the wait.
      cli.clock.advance(INPUT_REFUSED_EXIT_WAIT_MS)
      assert.strictEqual(cli.child.failure, undefined)
      assert.deepEqual(cli.signals, [])
    })
  }

  test('a refused write that waits fails the turn once the wait passes with the CLI running', async (t) => {
    const cli = scripted(t)
    const refused = expect(cli.child.send({ a: 1 }, AWAIT_EXIT)).rejects.toThrow()
    cli.writes[0](REFUSED)
    await refused
    const read = expect(cli.child.next()).rejects.toThrow(/agent_input_closed/)
    cli.clock.advance(INPUT_REFUSED_EXIT_WAIT_MS - 1)
    assert.strictEqual(cli.child.failure, undefined)
    assert.deepEqual(cli.signals, [])
    cli.clock.advance(1)
    await read
    assert.deepEqual(cli.signals, ['SIGTERM'])
  })

  test('by default a refused write fails the turn at the input error, not at the callback', async (t) => {
    const cli = scripted(t)
    const refused = expect(cli.child.send({ a: 1 })).rejects.toThrow(/agent_input_closed/)
    cli.writes[0](REFUSED)
    await refused
    assert.strictEqual(cli.child.failure, undefined)
    cli.inputError()
    assert.strictEqual(cli.child.failure?.code, 'agent_input_closed')
  })

  test('an input error with no waiting write in flight fails the turn', async (t) => {
    const cli = scripted(t)
    const sending = cli.child.send({ a: 1 }, AWAIT_EXIT)
    cli.writes[0]()
    await sending
    cli.inputError()
    assert.strictEqual(cli.child.failure?.code, 'agent_input_closed')
    assert.deepEqual(cli.signals, ['SIGTERM'])
  })
})
