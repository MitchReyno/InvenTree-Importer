import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe, vi } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AgentChild, TOOL_SESSION_LIMITS } from '#/agents/child.ts'

useSystemClock()

describe('child', () => {
  /** A child that prints one JSON line about `bytes` long, as Claude echoes an image tool result. */
  function echo(bytes: number, limits?: typeof TOOL_SESSION_LIMITS) {
    const script = `process.stdout.write(JSON.stringify({type:'user',data:'x'.repeat(${bytes})})+'\\n')`
    return new AgentChild(
      process.execPath,
      ['-e', script],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
      'lines',
      limits,
    )
  }

  // A delivered image is at most 1.25 MiB, so about 1.7 MB once base64-encoded in the echo.
  const IMAGE_RESULT_BYTES = 1_800_000

  test('a host session keeps its small frame limit', async () => {
    const child = echo(IMAGE_RESULT_BYTES)
    try {
      await expect(child.next()).rejects.toThrow(/agent_frame_capacity/)
    } finally {
      await child.close()
    }
  })

  test('a tool session reads an echoed image tool result', async () => {
    const child = echo(IMAGE_RESULT_BYTES, TOOL_SESSION_LIMITS)
    try {
      const frame = (await child.next()) as { type: string; data: string }
      assert.strictEqual(frame.type, 'user')
      assert.strictEqual(frame.data.length, IMAGE_RESULT_BYTES)
    } finally {
      await child.close()
    }
  })

  test('a tool session still refuses a line beyond its own limit', async () => {
    const child = echo(TOOL_SESSION_LIMITS.frameBytes + 1, TOOL_SESSION_LIMITS)
    try {
      await expect(child.next()).rejects.toThrow(/agent_frame_capacity/)
    } finally {
      await child.close()
    }
  })

  test('a reader that falls behind fails the turn before the queue outgrows its limit', async () => {
    // Five image-sized lines unread at once exceed the tool session's queue limit.
    const script = `for (let n = 0; n < 5; n++) process.stdout.write(JSON.stringify({type:'user',data:'x'.repeat(${IMAGE_RESULT_BYTES})})+'\\n')`
    const child = new AgentChild(
      process.execPath,
      ['-e', script],
      tmpdir(),
      { PATH: process.env.PATH },
      new AbortController().signal,
      'lines',
      TOOL_SESSION_LIMITS,
    )
    try {
      // Let the child print everything before reading anything.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await expect(
        (async () => {
          for (;;) {
            if ((await child.next()) === undefined) {
              return
            }
          }
        })(),
      ).rejects.toThrow(/agent_output_capacity/)
    } finally {
      await child.close()
    }
  })

  /** A child that ends as `script` says, with an out-of-memory kill count that reads `counts` in turn. */
  function ending(script: string, counts?: (number | undefined)[], signal?: AbortSignal) {
    return new AgentChild(
      process.execPath,
      ['-e', script],
      tmpdir(),
      { PATH: process.env.PATH },
      signal ?? new AbortController().signal,
      'lines',
      TOOL_SESSION_LIMITS,
      counts && (() => counts.shift()),
    )
  }

  const KILLED = "process.kill(process.pid, 'SIGKILL')"
  // Ignores SIGTERM, then says it is ready, so only a SIGKILL ends it.
  const STUBBORN =
    "process.on('SIGTERM', () => {}); console.log('{\"ready\":true}'); setInterval(() => {}, 1000)"

  async function exitCode(child: AgentChild) {
    try {
      while ((await child.next()) !== undefined) {
        /* Read to the end. */
      }
      return 'done'
    } catch (error) {
      return (error as Error).message
    } finally {
      await child.close()
    }
  }

  test('a CLI killed while its container counts a new out-of-memory kill ran out of memory', async () => {
    const child = ending(KILLED, [2, 3])
    assert.strictEqual(await exitCode(child), 'agent_memory_exhausted')
    assert.strictEqual(child.killedForMemory, true)
  })

  test('a kill or exit the container does not count as out of memory keeps its process failure', async () => {
    assert.strictEqual(await exitCode(ending(KILLED, [2, 2])), 'agent_process_failed')
    assert.strictEqual(await exitCode(ending(KILLED)), 'agent_process_failed')
    assert.strictEqual(await exitCode(ending(KILLED, [undefined, 1])), 'agent_process_failed')
    assert.strictEqual(await exitCode(ending(KILLED, [0, undefined])), 'agent_process_failed')
    assert.strictEqual(await exitCode(ending('process.exit(1)', [0, 1])), 'agent_process_failed')
  })

  test('a SIGKILL the app sends while stopping the CLI is never read as out of memory', async () => {
    const child = ending(STUBBORN, [0, 1])
    assert.deepEqual(await child.next(), { ready: true })
    await child.close()
    await expect(child.next()).rejects.toThrow(/agent_process_failed/)
    assert.strictEqual(child.killedForMemory, false)
  })

  test('a cancelled turn stays cancelled', async () => {
    const controller = new AbortController()
    const child = ending(STUBBORN, [0, 1], controller.signal)
    assert.deepEqual(await child.next(), { ready: true })
    controller.abort()
    assert.strictEqual(await exitCode(child), 'agent_cancelled')
    assert.strictEqual(child.killedForMemory, false)
  })

  test('a write that fails because the kernel killed the CLI reports the memory kill', async () => {
    // The CLI stops reading its input, then the kernel kills it before the app's own escalation.
    const child = ending(
      "process.on('SIGTERM', () => {}); process.stdin.destroy(); console.log('{\"ready\":true}'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 100)",
      [0, 1],
    )
    assert.deepEqual(await child.next(), { ready: true })
    await expect(
      (async () => {
        for (;;) {
          await child.send({ type: 'user', text: 'x'.repeat(64 * 1024) })
        }
      })(),
    ).rejects.toThrow(/agent_input_closed/)
    // As the session adapter does, wait for the exit before deciding why the turn failed.
    await child.close()
    assert.strictEqual(child.killedForMemory, true)
    await expect(child.next()).rejects.toThrow(/agent_memory_exhausted/)
  })

  test("a memory kill is read from the CLI's own exit, after the frames it completed", async () => {
    // A descendant ignores SIGTERM and holds the CLI's output open, so only the app's kill of the
    // group closes it, after the kernel has already killed the CLI.
    const child = ending(
      "const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'inherit' }); console.log('{\\\"ready\\\":true}'); console.log('{\\\"last\\\":true}'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 100)",
      [0, 1],
    )
    assert.deepEqual(await child.next(), { ready: true })
    // Read nothing until the CLI is dead; its last frame still comes first.
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(await child.next(), { last: true })
    // The next read fails before anything reaps the descendant.
    await expect(child.next()).rejects.toThrow(/agent_memory_exhausted/)
    assert.strictEqual(child.killedForMemory, true)
    await child.close()
    await expect(child.next()).rejects.toThrow(/agent_memory_exhausted/)
  })

  test('frames a CLI completed before its memory kill are read after its output has closed', async () => {
    const child = ending(
      "for (const frame of [{ ready: true }, { last: true }]) process.stdout.write(JSON.stringify(frame) + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)",
      [0, 1],
    )
    assert.deepEqual(await child.next(), { ready: true })
    // Read nothing until the CLI has exited and its output has closed.
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(await child.next(), { last: true })
    await expect(child.next()).rejects.toThrow(/agent_memory_exhausted/)
    await child.close()
  })

  test('output that arrives just after a memory kill is still read before the kill is reported', async (t) => {
    // A descendant holding the CLI's output writes the last frame only once the test has seen the
    // CLI's memory exit, as bytes still in flight would arrive.
    const dir = await mkdtemp(join(tmpdir(), 'bench-late-frame-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    const marker = join(dir, 'exit-seen')
    const descendant = `process.on('SIGTERM', () => {}); const wait = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(marker)})) { clearInterval(wait); process.stdout.write(JSON.stringify({ last: true }) + '\\n'); setInterval(() => {}, 1000) } }, 5)`
    const child = ending(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); process.stdout.write(JSON.stringify({ ready: true }) + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)`,
      [0, 1],
    )
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      const reading = child.next()
      // A broken detector fails here rather than leaving the descendant waiting for the marker.
      reading.catch(() => undefined)
      const deadline = Date.now() + 3000
      while (!child.killedForMemory) {
        assert.ok(Date.now() < deadline, 'the memory exit was never marked')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      // Hold the clock so the drain time can't pass however slowly the descendant writes.
      const now = performance.now()
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      await writeFile(marker, '')
      assert.deepEqual(await within(reading), { last: true })
      vi.restoreAllMocks()
      await expect(within(child.next())).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  test('a send refused after an earlier failure reports that failure', async () => {
    // The kernel kills the CLI when the app stops it for its oversized line, so the exit is
    // marked for memory after the frame-capacity failure.
    const child = ending(
      "process.on('SIGTERM', () => process.kill(process.pid, 'SIGKILL')); process.stdout.write('x'.repeat(" +
        (TOOL_SESSION_LIMITS.frameBytes + 1) +
        ')); setInterval(() => {}, 1000)',
      [0, 1],
    )
    await expect(child.next()).rejects.toThrow(/agent_frame_capacity/)
    await child.close()
    assert.strictEqual(child.killedForMemory, true)
    await expect(child.send({ type: 'user' })).rejects.toThrow(/agent_frame_capacity/)
    await expect(child.next()).rejects.toThrow(/agent_frame_capacity/)
  })

  /** Fails a read that takes longer than `ms`, so the test still reaches its cleanup. */
  function within<T>(read: Promise<T>, ms = 3000): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('read_timed_out')), ms)
    })
    return Promise.race([read, late]).finally(() => clearTimeout(timer))
  }

  test('output after a memory exit has drained does not replace the kill', async () => {
    // A descendant holding the CLI's output and error writes malformed and oversized output well
    // after the drain time; the reader is paused until then.
    const descendant =
      "process.on('SIGTERM', () => {}); setTimeout(() => { process.stdout.write('not json\\n'); process.stderr.write('e'.repeat(" +
      256 * 1024 +
      ')) }, 500); setInterval(() => {}, 1000)'
    const child = ending(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); process.stdout.write(JSON.stringify({ ready: true }) + '\\n'); process.stdout.write(JSON.stringify({ last: true }) + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)`,
      [0, 1],
    )
    try {
      await new Promise((resolve) => setTimeout(resolve, 900))
      assert.strictEqual(child.killedForMemory, true)
      assert.deepEqual(await within(child.next()), { ready: true })
      assert.deepEqual(await within(child.next()), { last: true })
      await expect(within(child.next())).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      await child.close()
    }
  })

  test('output is cut off once the drain time has passed, even before its timer runs', async (t) => {
    // The descendant writes bad output 50 ms after the test sees the exit, before the 200 ms timer;
    // the clock is moved past the deadline as a busy worker's would be.
    const dir = await mkdtemp(join(tmpdir(), 'bench-late-clock-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    const marker = join(dir, 'exit-seen')
    const descendant = `process.on('SIGTERM', () => {}); const wait = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(marker)})) { clearInterval(wait); setTimeout(() => process.stdout.write('not json\\n'), 50); setInterval(() => {}, 1000) } }, 5)`
    const child = ending(
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); process.stdout.write(JSON.stringify({ ready: true }) + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)`,
      [0, 1],
    )
    try {
      const deadline = Date.now() + 3000
      while (!child.killedForMemory) {
        assert.ok(Date.now() < deadline, 'the memory exit was never marked')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      const now = performance.now()
      vi.spyOn(performance, 'now').mockImplementation(() => now + 1000)
      await writeFile(marker, '')
      await new Promise((resolve) => setTimeout(resolve, 150))
      assert.deepEqual(await within(child.next()), { ready: true })
      await expect(within(child.next())).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })

  test('a drain timer that fires before its deadline still ends the read', async () => {
    // Timers run on a coarser clock than performance.now(), so the drain timer can fire just
    // before the deadline. Here the clock stays still until the drain timer has fired, then moves
    // on. A descendant holds the output open, so nothing else would wake the read.
    const child = ending(
      "require('node:child_process').spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'inherit' }); process.stdout.write(JSON.stringify({ ready: true }) + '\\n'); setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)",
      [0, 1],
    )
    const realNow = performance.now.bind(performance)
    const start = realNow()
    let frozen = true
    vi.spyOn(performance, 'now').mockImplementation(() => (frozen ? start : realNow()))
    try {
      assert.deepEqual(await within(child.next()), { ready: true })
      const pending = child.next()
      pending.catch(() => undefined)
      const deadline = Date.now() + 3000
      while (!child.killedForMemory) {
        assert.ok(Date.now() < deadline, 'the memory exit was never marked')
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      // Scheduled after the 200 ms drain timer and due later, so it runs after it.
      await new Promise((resolve) => setTimeout(resolve, 600))
      frozen = false
      await expect(within(pending)).rejects.toThrow(/agent_memory_exhausted/)
    } finally {
      vi.restoreAllMocks()
      await child.close()
    }
  })
})
