import { useSystemClock } from '#test/support/clocks.ts'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { assert, expect, afterAll, beforeAll, describe, test } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { decodeIsolated } from '#/media/decoder-runner.ts'
import { withDecoderAdmission } from '#/media/decoder-admission.ts'
import { requestDecode, reserveDispatcher, type DecoderWork } from '#/media/dispatcher-client.ts'
import {
  HOST_DECODER_LIMITS,
  runDecoderChild,
  type DecoderChildLimits,
  type DecoderGroups,
} from '#test/support/decoder-child.ts'
import {
  completeSummary,
  decodeSummary,
  decoderSamples,
  type DecoderRequest,
} from '#test/support/decoder-samples.ts'
import {
  HOST_TEST_DECODER_IMAGE,
  hostLaunch,
  hostLauncher,
  installHostDecoder,
} from '#test/support/host-decoder.ts'
import {
  checkedProcessGroup,
  killProcessGroup,
  processGroupAlive,
} from '#test/support/process-group.ts'

useSystemClock()

describe('host-decoder', () => {
  /** What the decoder container gives for each sample (`tests/qualification/host-decoder-parity.ts`). */
  const EXPECTED = {
    photo: {
      state: 'ready' as const,
      pages: [
        {
          width: 480,
          height: 360,
          renditions: [{ size: 'thumb' as const, width: 320, height: 240 }],
        },
      ],
      renditions: {
        state: 'ready' as const,
        sizes: [{ size: 'thumb' as const, width: 320, height: 240 }],
      },
      view: { state: 'ready' as const, view: [1024, 683], thumb: [480, 320] },
    },
    pdf: {
      state: 'ready' as const,
      pages: [{ width: 80, height: 60, renditions: [] }],
      renditions: { state: 'ready' as const, sizes: [] },
      view: { state: 'ready' as const, view: [240, 160], thumb: [240, 160] },
    },
  }

  /** Requests per sample: its decode, its renditions and its view. */
  const REQUESTS_PER_SAMPLE = 3

  /** Bounds a failure case's child that would not end by itself, well past its test deadline. */
  const CHILD_WATCHDOG_MS = 10_000
  /** How long a killed group's members may take to be reaped before the group counts as left behind. */
  const REAP_WINDOW_MS = 2_000
  /** How long cleanup waits for a dispatcher to shut down once its decoders have been ended. */
  const CLEANUP_BOUND_MS = 5_000

  const STALLED_RESTORE = fileURLToPath(new URL('../fixtures/stalled-restore.ts', import.meta.url))
  const PACKAGE = fileURLToPath(new URL('../../', import.meta.url))
  const SUPERVISOR = fileURLToPath(
    new URL('../support/host-decoder-supervisor.ts', import.meta.url),
  )
  const BOOTSTRAP = fileURLToPath(new URL('../support/host-decoder-bootstrap.ts', import.meta.url))
  /** Long enough for a decoder that was not held back to have started and recorded itself. */
  const UNHELD_START_MS = 1_000

  /** Restores an environment variable to a value saved earlier, removing it if it was unset. */
  function restoreEnvironment(name: string, saved: string | undefined) {
    if (saved === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = saved
    }
  }
  /** A decode deadline well past the child watchdog, so only an early end can finish inside it. */
  const IN_FLIGHT_DEADLINE_MS = 6 * CHILD_WATCHDOG_MS

  /** A decoder that starts a descendant sharing its output, then exits cleanly. */
  const SHARED_OUTPUT_DESCENDANT = [
    "const { spawn } = require('node:child_process')",
    "spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })",
    'process.exit(0)',
  ].join('\n')

  /**
   * A decoder that starts a descendant in a process group of its own, which keeps its output open,
   * records that descendant's ID in the file named by its argument, then exits cleanly.
   */
  const ESCAPED_DESCENDANT = [
    "const { spawn } = require('node:child_process')",
    "const { writeFileSync } = require('node:fs')",
    "const escaped = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
    "  detached: true, stdio: ['ignore', 'inherit', 'ignore'],",
    '})',
    'writeFileSync(process.argv[1], String(escaped.pid))',
    'process.exit(0)',
  ].join('\n')

  /** A decoder that records its process ID in the file named by its argument, then never ends. */
  const RUNNING_DECODER = [
    "require('node:fs').writeFileSync(process.argv[1], String(process.pid))",
    'setInterval(() => {}, 1000)',
  ].join('\n')

  /** Waits, within the child watchdog, for a decoder to record that it is running. */
  async function runningPid(marker: string) {
    const started = performance.now()
    for (;;) {
      const written = await readFile(marker, 'utf8').catch(() => '')
      if (written !== '') {
        return Number(written)
      }
      assert.ok(performance.now() - started < CHILD_WATCHDOG_MS, 'the decoder started')
      await delay(50)
    }
  }

  /** Whether a process is gone within the reap window. A zombie, killed but not reaped, is not. */
  async function processGone(pid: number) {
    assert.ok(Number.isSafeInteger(pid) && pid > 1, 'a process ID to check')
    const started = performance.now()
    for (;;) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          return true
        }
      }
      if (performance.now() - started > REAP_WINDOW_MS) {
        return false
      }
      await delay(50)
    }
  }

  /**
   * Kills the decoder recorded in `marker`, if one started, and reports whether it is gone within the
   * reap window. The decoder records its own process ID, which is also its group's, and is signalled
   * directly.
   */
  async function endRecordedDecoder(marker: string) {
    const decoder = Number(await readFile(marker, 'utf8').catch(() => ''))
    if (!Number.isSafeInteger(decoder) || decoder <= 1) {
      return true
    }
    try {
      process.kill(decoder, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
    return processGone(decoder)
  }

  /** Sends a raw decode request to a dispatcher socket and returns its status. */
  function postDecode(socket: string, image: string, packet: Buffer) {
    return new Promise<number | undefined>((resolve, reject) => {
      const sent = request(
        {
          socketPath: socket,
          path: '/decode',
          method: 'POST',
          agent: false,
          headers: { 'content-length': packet.length, 'x-decoder-image': image },
        },
        (res) => {
          res.resume()
          res.once('end', () => resolve(res.statusCode))
        },
      )
      sent.once('error', reject)
      sent.end(packet)
    })
  }

  async function pathExists(path: string) {
    try {
      await access(path)
      return true
    } catch {
      return false
    }
  }

  /**
   * Sends each request under its own reservation of `kind`, as the media worker does. The caller
   * holds the dispatcher's other slot, so inside the reservation an unreserved request is refused at
   * once, and the request can only succeed through the reservation.
   */
  function reserved(kind: DecoderWork): DecoderRequest {
    return async (send) => {
      const outcome = await withDecoderAdmission(HOST_TEST_DECODER_IMAGE, kind, null, async () => {
        const socket = process.env.INTAKE_MEDIA_DISPATCH_SOCKET ?? ''
        await expect(
          requestDecode(socket, HOST_TEST_DECODER_IMAGE, Buffer.from('{}\n'), 0),
        ).rejects.toMatchObject({
          message: 'decoder_dispatch_busy',
        })
        return { result: await send() }
      })
      assert.ok(outcome, `the ${kind} reservation was admitted`)
      return outcome.result
    }
  }

  function processGroupGone(group: number) {
    return !processGroupAlive(group)
  }

  /** Whether both groups are gone within the reap window. */
  async function groupsGone(groups: DecoderGroups) {
    const started = performance.now()
    for (;;) {
      const gone = processGroupGone(groups.supervisor) && processGroupGone(groups.decoder)
      if (gone || performance.now() - started > REAP_WINDOW_MS) {
        return gone
      }
      await delay(50)
    }
  }

  // TODO(#415): when the watchdog wins, the groups are signalled but not waited for.
  /** Runs `packet` in a controlled child and returns how it ended. */
  async function runControlled(packet: Buffer, limits: Partial<DecoderChildLimits>) {
    let groups: DecoderGroups | undefined
    let watchdog: NodeJS.Timeout | undefined
    const overrun = new Promise<never>((_resolve, reject) => {
      watchdog = setTimeout(() => reject(new Error('child_watchdog_expired')), CHILD_WATCHDOG_MS)
    })
    try {
      let boundRanOut = false
      const run = runDecoderChild(
        packet,
        { ...HOST_DECODER_LIMITS, ...limits },
        {
          onStart: (started) => {
            groups = started
          },
          onBoundRanOut: () => {
            boundRanOut = true
          },
        },
      )
      const outcome = await Promise.race([
        run.then(
          (output) => ({ output }),
          (error: Error) => ({ error: error.message }),
        ),
        overrun,
      ])
      assert.ok(groups !== undefined, 'the child started')
      return { ...outcome, gone: await groupsGone(groups), boundRanOut }
    } finally {
      clearTimeout(watchdog)
      if (groups !== undefined) {
        killProcessGroup(groups.decoder)
        killProcessGroup(groups.supervisor)
      }
    }
  }

  describe('the host decoder behind a test file dispatcher', () => {
    const served: string[] = []
    let installed: Awaited<ReturnType<typeof installHostDecoder>>

    beforeAll(async () => {
      installed = await installHostDecoder(async (image, packet, signal) => {
        served.push(image)
        return hostLaunch(image, packet, signal)
      })
    })

    afterAll(async () => {
      assert.ok(await within(installed.restore(), CHILD_WATCHDOG_MS), 'the dispatcher shut down')
    })

    const requests: [string, DecoderRequest | undefined][] = [
      ['no reservation', undefined],
      ['a decode reservation', reserved('decode')],
      ['a backfill reservation', reserved('backfill')],
      ['a figure reservation', reserved('figure')],
    ]
    for (const [name, send] of requests) {
      test(`decodes, renders renditions and a view with ${name}`, { timeout: 60_000 }, async () => {
        const samples = await decoderSamples()
        // A reserved request runs while another reservation holds the dispatcher's other slot.
        const holder = send ? await reserveDispatcher(installed.socket, installed.image) : null
        try {
          const before = served.length
          assert.deepEqual(
            await decodeSummary(installed.image, samples.photo, send),
            EXPECTED.photo,
          )
          assert.deepEqual(await decodeSummary(installed.image, samples.pdf, send), EXPECTED.pdf)
          assert.deepEqual(
            served.slice(before),
            Array(2 * REQUESTS_PER_SAMPLE).fill(HOST_TEST_DECODER_IMAGE),
          )
        } finally {
          holder?.release()
        }
      })
    }
  })

  describe('process group helpers', () => {
    test('refuse group IDs that would signal the test runner or every process', () => {
      for (const group of [undefined, 0, 1, -5, 1.5, Number.NaN]) {
        expect(() => checkedProcessGroup(group)).toThrow(
          expect.objectContaining({ message: 'process_group_required' }),
        )
      }
      assert.strictEqual(checkedProcessGroup(4242), 4242)
    })
  })

  /** Starts a decoder bootstrap on a decoder that records itself, with its go pipe on fd 3. */
  function startBootstrap(marker: string) {
    const bootstrap = spawn(
      process.execPath,
      [BOOTSTRAP, process.execPath, '-e', RUNNING_DECODER, marker],
      { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'] },
    )
    const control = bootstrap.stdio[3] as Writable
    const exited = once(bootstrap, 'exit').then(([code]) => code as number | null)
    return { bootstrap, control, exited }
  }

  /** Waits for `exited` within the child watchdog. */
  function exitWithin<T>(exited: Promise<T>) {
    return Promise.race([
      exited,
      delay(CHILD_WATCHDOG_MS).then(() => {
        throw new Error('child_watchdog_expired')
      }),
    ])
  }

  describe('the decoder bootstrap', () => {
    test('runs nothing while its supervisor has not reported it, and exits when it is lost', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'held-decoder-'))
      const marker = join(directory, 'running.pid')
      const { bootstrap, control, exited } = startBootstrap(marker)
      try {
        await delay(UNHELD_START_MS)
        assert.strictEqual(bootstrap.exitCode, null, 'the bootstrap waits for its supervisor')
        assert.strictEqual(
          await pathExists(marker),
          false,
          'the decoder ran before it was reported',
        )
        // The supervisor stopping before its report and then being killed closes this pipe.
        control.destroy()
        assert.notStrictEqual(await exitWithin(exited), 0)
        assert.strictEqual(
          await pathExists(marker),
          false,
          'the decoder ran after its supervisor was lost',
        )
      } finally {
        if (bootstrap.pid !== undefined) {
          killProcessGroup(bootstrap.pid)
        }
        await rm(directory, { recursive: true, force: true })
      }
    })

    test('becomes the decoder once told to start, so its starter reaps the decoder', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'released-decoder-'))
      const marker = join(directory, 'running.pid')
      const { bootstrap, control, exited } = startBootstrap(marker)
      try {
        control.write('1')
        const decoder = await runningPid(marker)
        assert.strictEqual(decoder, bootstrap.pid, 'the decoder runs in a process of its own')
        process.kill(decoder, 'SIGKILL')
        assert.strictEqual(await exitWithin(exited), null, 'the decoder was not this process')
        assert.strictEqual(await processGone(decoder), true, 'the decoder was not reaped')
      } finally {
        if (bootstrap.pid !== undefined) {
          killProcessGroup(bootstrap.pid)
        }
        await rm(directory, { recursive: true, force: true })
      }
    })
  })

  describe('the host decoder supervisor', () => {
    test('ends its decoder when it cannot report the decoder', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'unreported-decoder-'))
      const marker = join(directory, 'running.pid')
      const deadlineMs = 500
      const supervisor = spawn(
        process.execPath,
        [
          SUPERVISOR,
          String(deadlineMs),
          String(process.pid),
          process.execPath,
          '-e',
          RUNNING_DECODER,
          marker,
        ],
        { detached: true, stdio: ['ignore', 'ignore', 'pipe'] },
      )
      const exited = once(supervisor, 'exit')
      // Closed before the supervisor has started, so its report of the decoder fails.
      supervisor.stderr.destroy()
      try {
        const [code] = await Promise.race([
          exited,
          delay(CHILD_WATCHDOG_MS).then(() => {
            throw new Error('supervisor_did_not_exit')
          }),
        ])
        assert.strictEqual(code, 1, 'the supervisor reports the failure itself')
        // Long enough for a surviving decoder to have started and recorded itself.
        await delay(deadlineMs + 1_000)
        assert.strictEqual(
          await pathExists(marker),
          false,
          'a decoder its supervisor could not report was started',
        )
      } finally {
        if (supervisor.pid !== undefined) {
          killProcessGroup(supervisor.pid)
        }
        const stopped = await endRecordedDecoder(marker)
        await rm(directory, { recursive: true, force: true })
        assert.ok(stopped, 'a started decoder was still running after cleanup')
      }
    })

    test('is reaped before a launch whose supervisor stops responding is released', async () => {
      let groups: DecoderGroups | undefined
      let watchdog: NodeJS.Timeout | undefined
      const overrun = new Promise<never>((_resolve, reject) => {
        watchdog = setTimeout(() => reject(new Error('child_watchdog_expired')), CHILD_WATCHDOG_MS)
      })
      try {
        const run = runDecoderChild(
          Buffer.from('{}\n'),
          {
            ...HOST_DECODER_LIMITS,
            deadlineMs: 500,
            program: ['-e', 'setInterval(() => {}, 1000)'],
          },
          {
            onStart: (started) => {
              groups = started
              // A stopped supervisor can neither keep its deadline nor exit by itself.
              process.kill(started.supervisor, 'SIGSTOP')
            },
          },
        )
        const error = await Promise.race([
          run.then(
            () => undefined,
            (failure: Error) => failure.message,
          ),
          overrun,
        ])
        assert.strictEqual(error, 'decoder_interrupted')
        assert.ok(groups !== undefined, 'the child started')
        assert.strictEqual(
          processGroupGone(groups.supervisor),
          true,
          'the supervisor was reaped first',
        )
        assert.strictEqual(await groupsGone(groups), true)
      } finally {
        clearTimeout(watchdog)
        if (groups !== undefined) {
          killProcessGroup(groups.decoder)
          killProcessGroup(groups.supervisor)
        }
      }
    })
  })

  describe('the host launcher', () => {
    test('refuses an image other than the host test image', async () => {
      const samples = await decoderSamples()
      const unused = new AbortController().signal
      await expect(
        hostLaunch(`sha256:${'a'.repeat(64)}`, samples.photo, unused),
      ).rejects.toMatchObject({
        message: 'host_decoder_image_refused',
      })
    })

    test('fails a malformed packet and leaves no child', async () => {
      const outcome = await runControlled(Buffer.from('not a header\n'), {})
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })

    test('fails a child that exits early and leaves no child', async () => {
      const outcome = await runControlled(Buffer.from('{}\n'), {
        program: ['-e', 'process.exit(3)'],
      })
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })

    test('fails when the packet cannot be written and leaves no child', async () => {
      // The child closes its stdin unread and exits cleanly, so only the write error reports it.
      const outcome = await runControlled(Buffer.alloc(8 * 1024 * 1024), {
        program: ['-e', 'process.stdin.destroy()'],
      })
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })

    test('fails output past the bound and leaves no child', async () => {
      // The child writes past the bound and exits cleanly, so only the bound reports it.
      const outcome = await runControlled(Buffer.from('{}\n'), {
        outputLimitBytes: 1024,
        program: ['-e', 'process.stdout.write(Buffer.alloc(4096), () => process.exit(0))'],
      })
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })

    test('fails a decoder that leaves a descendant holding its output, and leaves no child', async () => {
      const outcome = await runControlled(Buffer.from('{}\n'), {
        program: ['-e', SHARED_OUTPUT_DESCENDANT],
      })
      // The supervisor ended the group, so the runner's bounds never ran out.
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })

    test('stops waiting for output a descendant outside its group holds open', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'escaped-descendant-'))
      const marker = join(directory, 'escaped.pid')
      try {
        const started = performance.now()
        const outcome = await runControlled(Buffer.from('{}\n'), {
          program: ['-e', ESCAPED_DESCENDANT, marker],
        })
        // The supervisor has exited; only the runner's pipe bound can end the wait.
        assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: true })
        assert.ok(performance.now() - started < HOST_DECODER_LIMITS.deadlineMs)
      } finally {
        const escaped = Number(await readFile(marker, 'utf8').catch(() => ''))
        if (escaped > 1) {
          process.kill(escaped, 'SIGKILL')
        }
        await rm(directory, { recursive: true, force: true })
      }
    })

    test('ends a child at its deadline and leaves no child', async () => {
      const outcome = await runControlled(Buffer.from('{}\n'), {
        deadlineMs: 500,
        program: ['-e', 'setInterval(() => {}, 1000)'],
      })
      // The supervisor ended it at the deadline, before the runner's own bound.
      assert.deepEqual(outcome, { error: 'decoder_interrupted', gone: true, boundRanOut: false })
    })
  })

  type InstalledHostDecoder = Awaited<ReturnType<typeof installHostDecoder>>

  /** Connects to a Unix socket and closes the connection; rejects if nothing is listening. */
  function connectTo(socket: string) {
    return new Promise<void>((resolve, reject) => {
      const connection = createConnection(socket, () => {
        connection.end()
        resolve()
      })
      connection.once('error', reject)
    })
  }

  /** The dispatcher socket a test sets before installing, which restoring must put back. */
  const PREVIOUS_SOCKET = join(tmpdir(), 'previous-dispatcher.sock')

  /**
   * Installs a host decoder, records its socket in `seen`, sends it a request whose decoder never
   * ends, waits for that decoder with `waitForDecoder`, then runs `act` with the decoder's process ID
   * and whether the launch has settled. Whatever happens, the decoder is ended, then the dispatcher
   * restored and the environment put back, each within a bound, before it returns or throws.
   */
  async function restoreInFlight(
    seen: { socket?: string },
    waitForDecoder: (marker: string) => Promise<number>,
    act: (
      installed: InstalledHostDecoder,
      decoder: number,
      launchSettled: () => boolean,
    ) => Promise<void>,
  ) {
    const saved = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
    const directory = await mkdtemp(join(tmpdir(), 'in-flight-launch-'))
    const marker = join(directory, 'running.pid')
    let settled = false
    // A deadline past the watchdog, so a restore that finishes inside it ended the launch itself.
    const running = hostLauncher({
      deadlineMs: IN_FLIGHT_DEADLINE_MS,
      program: ['-e', RUNNING_DECODER, marker],
    })
    let installed: InstalledHostDecoder | undefined
    try {
      process.env.INTAKE_MEDIA_DISPATCH_SOCKET = PREVIOUS_SOCKET
      installed = await installHostDecoder(async (image, packet, signal) => {
        try {
          return await running(image, packet, signal)
        } finally {
          settled = true
        }
      })
      seen.socket = installed.socket
      const answered = postDecode(installed.socket, installed.image, Buffer.from('{}\n')).catch(
        () => undefined,
      )
      const decoder = await waitForDecoder(marker)
      await act(installed, decoder, () => settled)
      await answered
    } finally {
      // The owned decoder is ended first, so a restore that stalled on it can still finish.
      const stopped = await endRecordedDecoder(marker)
      try {
        // A second restore after the one under test waits for the first, so it is bounded too.
        const restored =
          installed === undefined || (await within(installed.restore(), CLEANUP_BOUND_MS))
        assert.ok(restored, 'the dispatcher did not shut down within the cleanup bound')
      } finally {
        restoreEnvironment('INTAKE_MEDIA_DISPATCH_SOCKET', saved)
        await rm(directory, { recursive: true, force: true })
      }
      assert.ok(stopped, 'the in-flight decoder was still running after cleanup')
    }
  }

  /**
   * Whether `work` fulfils within `ms`; a rejection is passed on. The timer is cleared either way, so
   * it does not hold the test process open.
   */
  async function within(work: Promise<unknown>, ms: number) {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        work.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), ms)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Installs a host decoder whose socket path is too long to listen on, and checks it cleans up. */
  async function listenFailureLeavesNoDirectory() {
    const owned = await mkdtemp(join(tmpdir(), 'host-decoder-install-'))
    // A socket path this long is refused by the platform, so listening fails.
    const longTmp = join(owned, 'x'.repeat(120))
    await mkdir(longTmp)
    const savedTmp = process.env.TMPDIR
    process.env.TMPDIR = longTmp
    try {
      await expect(installHostDecoder()).rejects.toThrow()
      assert.deepEqual(await readdir(longTmp), [])
    } finally {
      restoreEnvironment('TMPDIR', savedTmp)
      await rm(owned, { recursive: true, force: true })
    }
  }

  describe('installing and restoring a host decoder', () => {
    const startingTmp: [string, string | undefined][] = [
      ['set', tmpdir()],
      ['unset', undefined],
    ]
    for (const [label, starting] of startingTmp) {
      test(`removes its directory when its socket cannot listen, with TMPDIR ${label}`, async () => {
        const original = process.env.TMPDIR
        restoreEnvironment('TMPDIR', starting)
        try {
          await listenFailureLeavesNoDirectory()
          assert.strictEqual(process.env.TMPDIR, starting, 'TMPDIR is back as it was')
          assert.strictEqual('TMPDIR' in process.env, starting !== undefined)
        } finally {
          restoreEnvironment('TMPDIR', original)
        }
      })
    }

    test('ends an in-flight launch before restoring the previous socket', async () => {
      const seen: { socket?: string } = {}
      await restoreInFlight(seen, runningPid, async (installed, decoder, launchSettled) => {
        await exitWithin(installed.restore())
        // Checked before cleanup, which would end the decoder and settle the launch itself.
        assert.strictEqual(launchSettled(), true, 'restore waited for the launch')
        assert.strictEqual(await processGone(decoder), true, 'restore ended the decoder')
        assert.strictEqual(process.env.INTAKE_MEDIA_DISPATCH_SOCKET, PREVIOUS_SOCKET)
      })
      assert.ok(seen.socket)
      assert.strictEqual(await pathExists(dirname(seen.socket)), false)
    })

    test('restores only once', async () => {
      const saved = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
      try {
        const installed = await installHostDecoder()
        assert.ok(
          await within(installed.restore(), CHILD_WATCHDOG_MS),
          'the first restore finished',
        )
        const later = join(tmpdir(), 'later-dispatcher.sock')
        process.env.INTAKE_MEDIA_DISPATCH_SOCKET = later
        assert.ok(
          await within(installed.restore(), CHILD_WATCHDOG_MS),
          'the second restore finished',
        )
        assert.strictEqual(
          process.env.INTAKE_MEDIA_DISPATCH_SOCKET,
          later,
          'a second restore changed the environment',
        )
      } finally {
        restoreEnvironment('INTAKE_MEDIA_DISPATCH_SOCKET', saved)
      }
    })

    test('closes its dispatcher when the test fails before restoring it', async () => {
      const seen: { socket?: string } = {}
      const waitFails = async () => {
        throw new Error('decoder_wait_failed')
      }
      await expect(restoreInFlight(seen, waitFails, async () => undefined)).rejects.toMatchObject({
        message: 'decoder_wait_failed',
      })
      assert.ok(seen.socket, 'the dispatcher was installed')
      assert.strictEqual(
        await pathExists(dirname(seen.socket)),
        false,
        'the socket directory was left',
      )
      await expect(
        connectTo(seen.socket),
        'the dispatcher still accepts connections',
      ).rejects.toThrow()
    })
  })

  describe('restoring a host decoder whose launch never settles', () => {
    test('closes the dispatcher and lets the test process exit', async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', STALLED_RESTORE], {
        cwd: PACKAGE,
        detached: true,
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      const exited = once(child, 'exit').then(([code]) => code as number | null)
      let output = ''
      child.stdout.on('data', (chunk: Buffer) => {
        output += String(chunk)
      })
      try {
        assert.strictEqual(await exitWithin(exited), 0, 'the test process exited by itself')
        const socket = output.trim()
        assert.ok(socket.endsWith('decoder.sock'), 'the stand-in reported its socket')
        assert.strictEqual(
          await pathExists(dirname(socket)),
          false,
          'the socket directory was left',
        )
        await expect(
          connectTo(socket),
          'the dispatcher still accepts connections',
        ).rejects.toThrow()
      } finally {
        if (child.pid !== undefined) {
          killProcessGroup(child.pid)
        }
      }
    })

    test('a bounded wait passes on a rejection', async () => {
      await expect(
        within(Promise.reject(new Error('restore_failed')), CHILD_WATCHDOG_MS),
      ).rejects.toMatchObject({
        message: 'restore_failed',
      })
    })
  })

  describe('a decode summary', () => {
    test('is complete for a ready decode, renditions and view, including no renditions', () => {
      assert.strictEqual(completeSummary(EXPECTED.photo), true)
      assert.strictEqual(completeSummary(EXPECTED.pdf), true)
    })

    test('is incomplete when the decode, its renditions or its view did not succeed', () => {
      assert.strictEqual(
        completeSummary({ state: 'failed', pages: [], renditions: null, view: null }),
        false,
      )
      assert.strictEqual(completeSummary({ ...EXPECTED.photo, pages: [] }), false)
      assert.strictEqual(
        completeSummary({ ...EXPECTED.photo, renditions: { state: 'failed' } }),
        false,
      )
      assert.strictEqual(completeSummary({ ...EXPECTED.photo, view: { state: 'failed' } }), false)
    })
  })

  describe('a host decoder waiting at a rendezvous', () => {
    test(
      'refuses a request whose peer never arrives, inside the client budget',
      { timeout: 30_000 },
      async () => {
        const directory = await mkdtemp(join(tmpdir(), 'decoder-rendezvous-'))
        const saved = process.env.INTAKE_TEST_DECODER_RENDEZVOUS
        let launched = false
        let installed: InstalledHostDecoder | undefined
        try {
          process.env.INTAKE_TEST_DECODER_RENDEZVOUS = directory
          installed = await installHostDecoder(async (image, packet, signal) => {
            launched = true
            return hostLaunch(image, packet, signal)
          })
          const samples = await decoderSamples()
          const digest = createHash('sha256').update(samples.photo).digest('hex')
          await expect(
            decodeIsolated(installed.image, {
              version: 'media-decode/1',
              digest,
              bytes: samples.photo,
            }),
          ).rejects.toMatchObject({ message: 'decoder_dispatch_refused' })
          assert.strictEqual(launched, false, 'a request alone at the rendezvous is not decoded')
          assert.deepEqual(await readdir(directory), [`${process.pid}.arrived`])
        } finally {
          try {
            const restored =
              installed === undefined || (await within(installed.restore(), CHILD_WATCHDOG_MS))
            assert.ok(restored, 'the dispatcher did not shut down within the child watchdog')
          } finally {
            restoreEnvironment('INTAKE_TEST_DECODER_RENDEZVOUS', saved)
            await rm(directory, { recursive: true, force: true })
          }
        }
      },
    )
  })

  describe('a failing host launch at the dispatcher socket', () => {
    let installed: Awaited<ReturnType<typeof installHostDecoder>>

    beforeAll(async () => {
      installed = await installHostDecoder(hostLauncher({ program: ['-e', 'process.exit(1)'] }))
    })

    afterAll(async () => {
      assert.ok(await within(installed.restore(), CHILD_WATCHDOG_MS), 'the dispatcher shut down')
    })

    test('is a 502 at the socket', async () => {
      assert.strictEqual(
        await postDecode(installed.socket, installed.image, Buffer.from('{}\n')),
        502,
      )
    })

    test('is decoder_dispatch_refused at the client', async () => {
      const samples = await decoderSamples()
      const digest = createHash('sha256').update(samples.photo).digest('hex')
      await expect(
        decodeIsolated(installed.image, {
          version: 'media-decode/1',
          digest,
          bytes: samples.photo,
        }),
      ).rejects.toMatchObject({ message: 'decoder_dispatch_refused' })
    })
  })
})
