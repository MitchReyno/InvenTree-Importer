import { useSystemClock } from '#test/support/clocks.ts'
// Lanes started for one credential version (design decision 6): start lines, greetings bound to
// their offer, the turn command's credential, and probes that read the keeper's removal records.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { connect as netConnect } from 'node:net'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { commandDigest } from '#/agents/shared-vm/journal.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { serveGuestTurn, type GuestTurnOptions } from './turns/guest-turn.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { freePort } from '@invimport/test-kit/io'
import { FIXTURES } from '#test/support/paths.ts'
import { nativeTurn } from './turns/native-turn.ts'
import { startGuestProvider } from './provider-proxy.ts'
import { openToolWorker, runToolWorker } from './turns/worker-turn.ts'
import { isolatedToolTurnAt } from './tool-client.ts'
import {
  closes,
  guestRoot,
  pairedGuestSocket,
  controlledProxy,
  toolWorkerListening,
  viaProxy,
} from '#test/support/vm-hops.ts'
import {
  laneContext,
  laneGreeting,
  laneManifest,
  laneTurn,
  laneRelay,
  laneWorld,
  rawGuest,
  realGuest,
  type LaneBinding,
  type LaneKind,
} from '#test/support/vm-lanes.ts'

useSystemClock()

describe('shared-vm-lanes', () => {
  const V1 = '11111111111111111111111111111111'
  const V2 = '22222222222222222222222222222222'
  const V3 = '33333333333333333333333333333333'

  /** What a driver call settled with: undefined when the turn ended done. */
  function settledWith(running: Promise<void>) {
    return running.then(
      () => undefined,
      (error: unknown) => error,
    )
  }

  function failureCode(error: unknown) {
    return error instanceof NativeSessionError ? error.code : error
  }

  test('dispatch reads the current selection before acquiring a lane, including removal', async (t) => {
    let selected: string | null = V1
    const world = await laneWorld(t, {}, { peerWaitMs: 500 }, async (kind) => {
      assert.deepEqual(kind, { provider: 'codex', authentication: 'api_key' })
      return selected
    })
    const turn = laneContext(laneManifest('codex', 'plain', 'api_key'), {})
    const sealed = structuredClone(turn.value.manifest)
    selected = null
    const failed = await settledWith(world.bridge.driver(laneTurn, turn.value))
    assert.strictEqual(failureCode(failed), 'agent_login_required')
    assert.deepEqual(turn.children, [])
    selected = V2
    await world.offer('codex-key', 'plain')
    const running = settledWith(world.bridge.driver(laneTurn, turn.value))
    const started = await world.started()
    assert.strictEqual(started.binding.selector, V2)
    const frames = await rawGuest(started)
    await expect(frames.read()).rejects.toThrow()
    assert.strictEqual(failureCode(await running), 'agent_login_required')
    assert.deepEqual(turn.children, [])
    selected = V1
    world.keeper.versions.add(V1)
    await world.offer('codex-key', 'plain')
    const retry = settledWith(world.bridge.driver(laneTurn, turn.value))
    const next = await world.started()
    assert.strictEqual(next.binding.selector, V1)
    const peer = await rawGuest(next)
    const command = await peer.read()
    assert.deepEqual(command.credential, {
      route: 'codex-key',
      version_id: V1,
      run_id: next.binding.run_id,
    })
    await peer.send({ done: true })
    assert.strictEqual(await retry, undefined)
    assert.deepEqual(turn.value.manifest, sealed)
  })

  test('an absent plain key relay reports VM unavailable before checking credentials', async (t) => {
    const world = await laneWorld(t, {}, { peerWaitMs: 50 })
    const turn = laneContext(laneManifest('codex', 'plain', 'api_key'), { credentialVersion: V1 })
    assert.strictEqual(
      failureCode(await settledWith(world.bridge.driver(laneTurn, turn.value))),
      'agent_vm_unavailable',
    )
    assert.deepEqual(turn.children, [])
  })

  for (const provider of ['claude', 'codex'] as const) {
    for (const profile of ['plain', 'tools'] as const) {
      test(
        provider + ' admitted key turn reaches its provider through the ' + profile + ' listener',
        async (t) => {
          const world = await laneWorld(t, {}, { startedIdleMs: 10000 })
          const root = world.root
          const turn = laneContext(laneManifest(provider, profile, 'api_key'), {
            credentialVersion: V1,
          })
          const port = await freePort()
          const sessions =
            profile === 'tools' ? join(root, 'home/node/sessions') : world.sessionsRoot
          const cwd = join(sessions, turn.value.identity.lineage)
          for (const path of ['run/turn', 'run/api-key', 'run/egress', 'home/node/.claude'])
            await mkdir(join(root, path), { recursive: true })
          await mkdir(cwd, { recursive: true, mode: 0o700 })
          await writeFile(
            join(cwd, 'fake-session.json'),
            JSON.stringify({
              mode: 'resume-only',
              tools: ['status'],
              toolProfile: profile === 'tools',
              proxyPort: port,
              connectProvider: true,
            }),
          )
          await writeFile(join(root, 'run/api-key/secret'), 'fixture-worker', { mode: 0o600 })
          const executable = join(root, 'provider.cjs')
          await writeFile(
            executable,
            '#!/usr/bin/env node\n' + (await readFile(join(FIXTURES, 'session-agent.cjs'), 'utf8')),
            { mode: 0o700 },
          )
          const name =
            provider === 'claude' ? 'INTAKE_CLAUDE_EXECUTABLE' : 'INTAKE_CODEX_EXECUTABLE'
          for (const [key, value] of [
            [name, executable],
            ['INTAKE_VM_API_KEY_PROVIDER', provider],
          ]) {
            const previous = process.env[key]
            process.env[key] = value
            testCleanup(t).after(() => {
              if (previous === undefined) delete process.env[key]
              else process.env[key] = previous
            })
          }
          world.keeper.versions.add(V1)
          await world.offer(provider === 'claude' ? 'claude-key' : 'codex-key', profile)
          const running = settledWith(
            world.bridge.driver(
              { ...laneTurn, tools: ['status'], nextDelivery: async () => undefined },
              turn.value,
            ),
          )
          const started = await world.started()
          assert.strictEqual(started.binding.version_id, V1)
          const deployment = join(import.meta.dirname, '../../../../tooling/deployment')
          const policy = join(root, 'policy-' + started.binding.run_id + '.json')
          if (profile === 'plain') {
            const specs = await import(join(deployment, 'keeper/container-specs.mjs'))
            await writeFile(policy, JSON.stringify(specs.plainKeyPolicy(started.binding.route)))
          }
          // On tool profiles only the paired supervisor publishes this file.
          const sidecar = spawn(
            'python3',
            ['-B', join(deployment, 'tests/dispatch/controlled-egress.py'), root, policy],
            {
              env: { PATH: process.env.PATH, INTAKE_VM_API_KEY_PROVIDER: provider },
              stdio: ['ignore', 'pipe', 'inherit'],
            },
          )
          const closed = once(sidecar, 'close')
          testCleanup(t).after(async () => {
            sidecar.kill()
            await closed
          })
          const ready = await Promise.race([once(sidecar.stdout, 'data'), closed])
          assert.strictEqual(String(ready[0]).trim(), 'ready')
          if (profile === 'plain') {
            const { proxy } = await startGuestProvider(process.env, {
              port,
              egressRoot: join(root, 'run/egress'),
            })
            assert.ok(proxy)
            testCleanup(t).after(() => proxy.close())
            await realGuest(world, started, (context, opening, request, tools, evidence) =>
              nativeTurn(context, opening, request, tools, evidence, root, port),
            )
          } else {
            for (const [name, value] of Object.entries({
              INTAKE_VM_LANE_SELECTOR: started.binding.selector,
              INTAKE_VM_CREDENTIAL_VERSION: started.binding.version_id!,
              INTAKE_VM_CREDENTIAL_MISSING: '0',
              INTAKE_VM_RUN_ID: started.binding.run_id,
            })) {
              const previous = process.env[name]
              process.env[name] = value
              testCleanup(t).after(() => {
                if (previous === undefined) delete process.env[name]
                else process.env[name] = previous
              })
            }
            const worker = await openToolWorker(root, port)
            testCleanup(t).after(() => {
              worker.server.close()
              worker.proxy.close()
            })
            await Promise.all([
              runToolWorker(worker),
              realGuest(
                world,
                started,
                isolatedToolTurnAt(join(root, 'run/turn/worker.sock'), worker.credential),
              ),
            ])
          }
          assert.strictEqual(await running, undefined)
          assert.strictEqual(
            await readFile(join(root, 'resolved'), 'utf8'),
            provider === 'codex' ? 'api.openai.com.' : 'api.anthropic.com.',
          )
        },
      )
    }
    for (const kind of ['plain', 'tools'] as const) {
      test(
        provider + ' ' + kind + ' probes the original key turn after its version is removed',
        async (t) => {
          const route = provider === 'claude' ? 'claude-key' : 'codex-key'
          for (const proof of ['wire', 'removal']) {
            const world = await laneWorld(t)
            world.keeper.holdRemovals = true
            world.keeper.versions.add(V1).add(V2)
            await world.offer(route, kind)
            await world.offer(route, kind)
            const turn = laneContext(laneManifest(provider, kind, 'api_key'), {
              credentialVersion: V1,
            })
            const running = settledWith(world.bridge.driver(laneTurn, turn.value))
            const first = await world.started()
            const command = await (await rawGuest(first)).read()
            const recorded = (turn.children[0] as { command: string }).command
            assert.strictEqual(JSON.stringify(command), recorded)
            assert.strictEqual(first.binding.version_id, V1)
            first.socket.destroy()
            await closes(first.lane)
            await world.keeper.remove(first.binding.run_id)
            world.keeper.versions.delete(V1)
            world.keeper.defaults[route] = V2
            const probe = await world.started()
            assert.strictEqual(probe.selector, 'probe')
            assert.strictEqual(probe.binding.route, route)
            assert.deepEqual(
              [probe.binding.version_id, probe.binding.credential_missing],
              [null, false],
            )
            if (proof === 'wire') {
              const peer = await rawGuest(probe)
              assert.strictEqual(JSON.stringify((await peer.read()).inspectTerminal), recorded)
              await peer.send({ terminalOutcome: 'done' })
              assert.strictEqual(await running, undefined)
            } else {
              await realGuest(world, probe, async () => assert.fail('probe launched a provider'))
              assert.strictEqual(failureCode(await running), 'agent_process_failed')
            }
          }
        },
      )

      test(
        provider + ' key on ' + kind + ' reaches its provider and resumes across rotation',
        async (t) => {
          const world = await laneWorld(t)
          world.keeper.versions.add(V1).add(V2)
          const route = provider === 'claude' ? 'claude-key' : 'codex-key'
          const seen: (string | undefined)[] = []
          for (const credentialVersion of [V1, V2]) {
            await world.offer(route, kind)
            const turn = laneContext(laneManifest(provider, kind, 'api_key'), { credentialVersion })
            const resume = credentialVersion === V2 ? 'thread-one' : undefined
            const running = settledWith(world.bridge.driver({ ...laneTurn, resume }, turn.value))
            const started = await world.started()
            assert.strictEqual(started.binding.route, route)
            assert.strictEqual(started.binding.version_id, credentialVersion)
            const turnThroughProxy =
              (port: number): NonNullable<Parameters<typeof realGuest>[2]> =>
              async (context, opening) => {
                assert.strictEqual(context.manifest.agent?.authentication, 'api_key')
                assert.strictEqual(await viaProxy(port), 'pong')
                seen.push(opening.resume)
              }
            if (kind === 'tools') {
              const worker = await toolWorkerListening(
                t,
                turnThroughProxy,
                provider,
                undefined,
                'api_key',
                started.binding,
              )
              await realGuest(
                world,
                started,
                isolatedToolTurnAt(worker.socketPath, worker.credential),
              )
              await worker.running
            } else {
              const { port } = await controlledProxy(t, provider, 'api_key')
              await realGuest(world, started, turnThroughProxy(port))
            }
            assert.strictEqual(await running, undefined)
          }
          assert.deepEqual(seen, [undefined, 'thread-one'])
        },
      )
    }
  }

  for (const kind of ['plain', 'tools'] as const) {
    test('a lost key file on ' + kind + ' sends no command for the named version', async (t) => {
      const world = await laneWorld(t)
      world.keeper.versions.add(V1).add(V2)
      world.keeper.defaults['codex-key'] = V1
      world.keeper.lostKeys.add(V2)
      await world.offer('codex-key', kind)
      const turn = laneContext(laneManifest('codex', kind, 'api_key'), { credentialVersion: V2 })
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const started = await world.started()
      assert.strictEqual(started.binding.credential_missing, true)
      assert.strictEqual(started.binding.version_id, null)
      const frames = await rawGuest(started)
      await expect(frames.read()).rejects.toThrow()
      assert.strictEqual(failureCode(await running), 'agent_login_required')
      assert.deepEqual(turn.children, [])
    })

    test('a missing key on ' + kind + ' starts no turn even with a subscription', async (t) => {
      const world = await laneWorld(t)
      world.keeper.versions.add(V1)
      world.keeper.defaults.codex = V1
      await world.offer('codex-key', kind)
      const turn = laneContext(laneManifest('codex', kind, 'api_key'))
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const started = await world.started()
      assert.strictEqual(started.binding.credential_missing, true)
      await realGuest(world, started, async () => assert.fail('started')).catch(() => undefined)
      assert.strictEqual(failureCode(await running), 'agent_login_required')
      assert.deepEqual(turn.children, [])
    })
  }

  test('the relay fixture preserves guest bytes after a split start line', async (t) => {
    // Match relay.mjs awaitStart. Stop before TLS so we can inspect the bytes it inherits.
    const world = await laneWorld(t)
    const relay = laneRelay(t, world, {
      beforeResolve: async (_route, selector) => {
        throw new Error('before_tls_' + selector)
      },
    })
    const { lane, started } = await relay.offer('claude', 'plain')
    const payload = Buffer.from([0x16, 0x03, 0x01, 0x00, 0xff])
    lane.emit('data', Buffer.from('go pr'))
    lane.emit('data', Buffer.concat([Buffer.from('obe\n'), payload]))
    await expect(started).rejects.toThrow(/before_tls_probe/)
    assert.deepEqual(lane.read(), payload)
  })

  test("a turn's lane starts with go default, and its command names the route, the mounted version and the keeper's run, recorded before it is sent", async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1)
    world.keeper.defaults.claude = V1
    await world.offer('claude', 'plain')
    let receivedAtRecord: number | undefined
    let received = 0
    const turn = laneContext(laneManifest('claude', 'plain'), {
      onRecord: () => {
        receivedAtRecord = received
      },
    })
    const running = settledWith(world.bridge.driver(laneTurn, turn.value))
    const started = await world.started()
    assert.strictEqual(started.selector, 'default')
    assert.deepEqual(started.binding, {
      selector: 'default',
      route: 'claude',
      version_id: V1,
      run_id: started.binding.run_id,
      credential_missing: false,
    })
    const guest = await rawGuest(started)
    const command = await guest.read()
    received += 1
    assert.deepEqual(command.credential, {
      route: 'claude',
      version_id: V1,
      run_id: started.binding.run_id,
    })
    // Recorded, exactly as sent, before the guest had anything.
    assert.strictEqual(receivedAtRecord, 0)
    assert.strictEqual(turn.children.length, 1)
    assert.deepEqual(turn.children[0], { kind: 'vm', command: JSON.stringify(command) })
    await guest.send({ done: true })
    assert.strictEqual(await running, undefined)
  })

  test('two waiting turns keep their own runs when the later version greets first', async (t) => {
    const world = await laneWorld(t, {}, { startupHoldMs: 500, peerWaitMs: 5000 })
    world.keeper.versions.add(V1).add(V2)
    world.keeper.defaults.claude = V1
    await world.offer('claude', 'plain')
    await world.offer('claude', 'plain')
    const manifest = laneManifest('claude', 'plain')
    const first = laneContext(manifest)
    const firstRun = settledWith(world.bridge.driver(laneTurn, first.value))
    const firstLane = await world.started()
    // Keep A waiting for its greeting. Only the startup hold expiring can let B start.
    world.keeper.defaults.claude = V2
    const second = laneContext(manifest)
    const secondRun = settledWith(world.bridge.driver(laneTurn, second.value))
    const secondLane = await world.started()
    assert.notStrictEqual(firstLane.binding.run_id, secondLane.binding.run_id)
    for (const [turn, lane, version] of [
      [second, secondLane, V2],
      [first, firstLane, V1],
    ] as const) {
      assert.deepEqual(turn.children, [])
      assert.strictEqual(lane.selector, 'default')
      assert.strictEqual(lane.binding.version_id, version)
      const guest = await rawGuest(lane)
      const command = await guest.read()
      assert.strictEqual(command.attemptId, turn.value.identity.attemptId)
      assert.deepEqual(command.credential, {
        route: 'claude',
        version_id: version,
        run_id: lane.binding.run_id,
      })
      assert.deepEqual(turn.children, [{ kind: 'vm', command: JSON.stringify(command) }])
      await guest.send({ done: true })
    }
    assert.deepEqual(await Promise.all([firstRun, secondRun]), [undefined, undefined])
  })

  test('two attempts of one route across a credential save each run on a lane of their own version', async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1).add(V2).add(V3)
    world.keeper.defaults.claude = V1
    for (let lane = 0; lane < 3; lane++) {
      await world.offer('claude', 'plain')
    }
    const manifest = laneManifest('claude', 'plain')
    const first = laneContext(manifest)
    const firstRun = settledWith(world.bridge.driver(laneTurn, first.value))
    const firstLane = await world.started()
    const firstGuest = await rawGuest(firstLane)
    const firstCommand = await firstGuest.read()
    // Its provider is admitted, so the next turn may start.
    await firstGuest.send({ provider: { providerSessionId: 'p1', actualModel: 'haiku' } })
    assert.deepEqual(await firstGuest.read(), { ok: true })
    // A save moves the guest default before the second turn starts.
    world.keeper.defaults.claude = V2
    const second = laneContext(manifest)
    const secondRun = settledWith(world.bridge.driver(laneTurn, second.value))
    const secondLane = await world.started()
    const secondGuest = await rawGuest(secondLane)
    const secondCommand = await secondGuest.read()
    await secondGuest.send({ done: true })
    // A turn that names its version starts its lane with it.
    const third = laneContext(manifest, { credentialVersion: V3 })
    const thirdRun = settledWith(world.bridge.driver(laneTurn, third.value))
    const thirdLane = await world.started()
    const thirdGuest = await rawGuest(thirdLane)
    const thirdCommand = await thirdGuest.read()
    await thirdGuest.send({ done: true })
    await firstGuest.send({ done: true })
    assert.deepEqual(
      [firstLane.selector, secondLane.selector, thirdLane.selector],
      ['default', 'default', V3],
    )
    const seen = [
      [first, firstLane, firstCommand],
      [second, secondLane, secondCommand],
      [third, thirdLane, thirdCommand],
    ] as const
    assert.deepEqual(
      seen.map(([turn, lane, command]) => [
        command.attemptId === turn.value.identity.attemptId,
        (command.credential as LaneBinding).version_id,
        (command.credential as LaneBinding).run_id === lane.binding.run_id,
      ]),
      [
        [true, V1, true],
        [true, V2, true],
        [true, V3, true],
      ],
    )
    assert.deepEqual(await Promise.all([firstRun, secondRun, thirdRun]), [
      undefined,
      undefined,
      undefined,
    ])
  })

  test("a turn never takes a probe's guest, which mounts nothing, nor a probe a turn's", async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1)
    world.keeper.defaults.claude = V1
    for (let lane = 0; lane < 3; lane++) {
      await world.offer('claude', 'plain')
    }
    const manifest = laneManifest('claude', 'plain')
    const interrupted = laneContext(manifest)
    const interruptedRun = settledWith(world.bridge.driver(laneTurn, interrupted.value))
    const firstLane = await world.started()
    await (await rawGuest(firstLane)).read()
    // Its connection drops after dispatch: its probe and a new turn both wait on the route.
    firstLane.socket.destroy()
    const probeLane = await world.started()
    const next = laneContext(manifest)
    const nextRun = settledWith(world.bridge.driver(laneTurn, next.value))
    const nextLane = await world.started()
    assert.deepEqual([probeLane.selector, nextLane.selector], ['probe', 'default'])
    // The turn's guest greets first, then the probe's; each goes to its own waiter.
    const nextGuest = await rawGuest(nextLane)
    const prober = await rawGuest(probeLane)
    const nextCommand = await nextGuest.read()
    const inspected = await prober.read()
    assert.strictEqual(nextCommand.attemptId, next.value.identity.attemptId)
    assert.strictEqual((nextCommand.credential as LaneBinding).run_id, nextLane.binding.run_id)
    assert.strictEqual(
      (inspected.inspectTerminal as Record<string, unknown>).attemptId,
      interrupted.value.identity.attemptId,
    )
    await prober.send({ terminalOutcome: 'done' })
    await nextGuest.send({ done: true })
    assert.deepEqual(await Promise.all([interruptedRun, nextRun]), [undefined, undefined])
  })

  test('only the attempt a lane was started for can claim it: its guest goes when that attempt leaves', async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1)
    world.keeper.defaults.claude = V1
    await world.offer('claude', 'plain')
    const manifest = laneManifest('claude', 'plain')
    const leaving = new AbortController()
    const first = laneContext(manifest, { signal: leaving.signal })
    const firstRun = settledWith(world.bridge.driver(laneTurn, first.value))
    const started = await world.started()
    // A second turn of the route waits with no offer of its own.
    const second = laneContext(manifest)
    const secondRun = settledWith(world.bridge.driver(laneTurn, second.value))
    await delay(200)
    leaving.abort(new Error('cancelled'))
    assert.ok(await firstRun)
    // The guest started for the first turn is closed, not handed to the second.
    const greeted = rawGuest(started)
      .then((frames) => frames.read())
      .then(
        (frame) => frame,
        (error: unknown) => error,
      )
    await closes(started.socket)
    assert.ok((await greeted) instanceof Error)
    assert.deepEqual(second.children, [])
    // With no lane of its own, the second turn gets no connection and sends nothing.
    assert.ok(await secondRun)
  })

  test("a greeting that doesn't name the start line it was started with, or names no lane, is refused", async (t) => {
    for (const greeting of [
      (binding: LaneBinding) => ({ lane: { ...binding, selector: 'probe', version_id: null } }),
      (binding: LaneBinding) => ({ lane: { ...binding, route: 'codex' } }),
      // Started for V1, it can't have mounted V2.
      (binding: LaneBinding) => ({ lane: { ...binding, version_id: V2 } }),
      (binding: LaneBinding) => ({ lane: { ...binding, selector: 'default' } }),
      (binding: LaneBinding) => ({ lane: { ...binding, extra: true } }),
      () => ({ lane: undefined }),
    ]) {
      const world = await laneWorld(t)
      world.keeper.versions.add(V1).add(V2)
      world.keeper.defaults.claude = V2
      await world.offer('claude', 'plain')
      const turn = laneContext(laneManifest('claude', 'plain'), { credentialVersion: V1 })
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const started = await world.started()
      const frames = await rawGuest(started, greeting(started.binding))
      await expect(frames.read()).rejects.toThrow()
      assert.deepEqual(turn.children, [])
      assert.ok(await running)
    }
  })

  test('a guest whose credential is missing greets so, and its attempt waits for login having sent nothing', async (t) => {
    const world = await laneWorld(t)
    // Signed out: the default is none.
    await world.offer('claude', 'plain')
    const turn = laneContext(laneManifest('claude', 'plain'))
    const running = settledWith(world.bridge.driver(laneTurn, turn.value))
    const started = await world.started()
    assert.strictEqual(started.binding.credential_missing, true)
    const frames = await rawGuest(started)
    await expect(frames.read()).rejects.toThrow()
    assert.strictEqual(failureCode(await running), 'agent_login_required')
    assert.deepEqual(turn.children, [])
  })

  test("the guest greets with its lane, and refuses a command whose credential isn't its mount", async (t) => {
    const root = await guestRoot(t)
    const lane: LaneBinding = {
      selector: 'default',
      route: 'claude',
      version_id: V1,
      run_id: randomUUID(),
      credential_missing: false,
    }
    const manifest = laneManifest('claude', 'plain')
    const command = (credential: Record<string, unknown>) => ({
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest,
      text: 'Opening',
      instructions: 'Rules',
      tools: [],
      credential,
    })
    const runs: string[] = []
    const options: GuestTurnOptions = {
      provider: 'claude',
      isolated: false,
      reapProof: false,
      sessionsRoot: join(root, 'sessions'),
      reapPath: join(root, 'reap'),
      policyPath: join(root, 'policy.json'),
      lane,
      runNative: async () => {
        runs.push('ran')
      },
    }
    const own = { route: 'claude', version_id: V1, run_id: lane.run_id }
    for (const credential of [
      { ...own, version_id: V2 },
      { ...own, run_id: randomUUID() },
      { ...own, route: 'codex' },
      { route: 'claude', version_id: V1 },
    ]) {
      const peer = await pairedGuestSocket(t, root)
      const serving = serveGuestTurn(peer.socket, options)
      const greeting = await peer.coordinator.frame()
      assert.deepEqual(greeting.lane, lane)
      const sent = command(credential)
      peer.coordinator.send(sent)
      await expect(serving).rejects.toThrow(/credential_mismatch/)
      // Nothing ran and nothing was journaled.
      const journals = await readdir(join(root, 'sessions', sent.lineage)).catch(() => [])
      assert.deepEqual(journals, [], JSON.stringify(credential))
    }
    assert.deepEqual(runs, [])
    const mismatch = await pairedGuestSocket(t, root)
    const rejected = serveGuestTurn(mismatch.socket, options)
    await mismatch.coordinator.frame()
    mismatch.coordinator.send({
      ...command(own),
      manifest: laneManifest('claude', 'plain', 'api_key'),
    })
    await expect(rejected).rejects.toThrow(/wrong_guest_route/)
    assert.deepEqual(runs, [])
    // Reverse the mismatch with a credential that does match the key mount.
    const keyPeer = await pairedGuestSocket(t, root)
    const keyLane = { ...lane, route: 'claude-key' as const }
    const refused = serveGuestTurn(keyPeer.socket, { ...options, lane: keyLane })
    await keyPeer.coordinator.frame()
    keyPeer.coordinator.send(command({ ...own, route: keyLane.route }))
    await expect(refused).rejects.toThrow(/wrong_guest_route/)
    assert.deepEqual(runs, [])
    // Its own credential runs.
    const peer = await pairedGuestSocket(t, root)
    const serving = serveGuestTurn(peer.socket, options)
    await peer.coordinator.frame()
    peer.coordinator.send(command(own))
    assert.deepEqual(await peer.coordinator.frame(), { done: true })
    await serving
    assert.deepEqual(runs, ['ran'])
  })

  describe('keeper launch arguments let tool probes and missing credentials reach their supervisor', () => {
    for (const route of ['claude', 'codex', 'claude-key', 'codex-key']) {
      for (const mode of ['probe', 'missing', 'selected']) {
        test(route + ' ' + mode, async (t) => {
          const specs = await import(
            join(import.meta.dirname, '../../../../tooling/deployment/keeper/container-specs.mjs')
          )
          const root = await guestRoot(t)
          await mkdir(join(root, 'run/turn'), { recursive: true })
          const spec = specs.toolTurn({
            runId: randomUUID(),
            route,
            guestDir: root,
            turnDir: join(root, 'turn'),
            image: 'fixture',
            delivery: 'file',
            selector: mode === 'probe' ? 'probe' : 'default',
            versionId: mode === 'selected' ? V1 : null,
            credentialMissing: mode === 'missing',
            removalRecords: join(root, 'removed'),
          })
          // Feed the production worker the keeper's exact environment, not a fabricated socket.
          for (let i = 0; i < spec.worker.args.length; i++) {
            if (spec.worker.args[i] !== '--env') continue
            const [name, ...parts] = spec.worker.args[++i].split('=')
            const previous = process.env[name]
            process.env[name] = parts.join('=')
            testCleanup(t).after(() => {
              if (previous === undefined) delete process.env[name]
              else process.env[name] = previous
            })
          }
          const worker = await openToolWorker(root, await freePort())
          testCleanup(t).after(() => {
            worker.server.close()
            worker.proxy.close()
          })
          let ran = false
          worker.runNative = async () => {
            ran = true
          }
          const serving = runToolWorker(worker)
          const socket = netConnect(join(root, 'run/turn/worker.sock'))
          testCleanup(t).after(() => socket.destroy())
          await once(socket, 'connect')
          // Keeper can now observe the real socket and launch the supervisor, even without a key.
          const frames = new Frames(socket)
          await frames.send({
            credential: worker.credential,
            manifest: laneManifest(
              route.startsWith('claude') ? 'claude' : 'codex',
              'tools',
              route.endsWith('-key') ? 'api_key' : 'subscription',
            ),
            identity: { lineage: randomUUID(), attemptId: randomUUID(), turn: '1' },
            opening: laneTurn,
          })
          assert.strictEqual(
            (await frames.read()).outcome,
            mode === 'selected' ? 'done' : 'agent_turn_failed',
          )
          await serving
          assert.strictEqual(ran, mode === 'selected')
        })
      }
    }
  })

  test('the worker checks the command credential before starting the provider', async (t) => {
    for (const method of ['subscription', 'api_key'] as const) {
      for (const variant of ['version', 'run', 'route', 'missing', 'method', 'matching']) {
        const runs: string[] = []
        const worker = await toolWorkerListening(
          t,
          () => async () => {
            runs.push('ran')
          },
          'claude',
          false,
          method,
        )
        const credential = {
          ...worker.credential,
          ...(variant === 'version' ? { version_id: V2 } : {}),
          ...(variant === 'run' ? { run_id: randomUUID() } : {}),
          ...(variant === 'route' ? { route: 'codex-key' } : {}),
        }
        const socket = netConnect(worker.socketPath)
        testCleanup(t).after(() => {
          socket.destroy()
        })
        await once(socket, 'connect')
        const frames = new Frames(socket)
        await frames.send({
          ...(variant === 'missing' ? {} : { credential }),
          manifest: laneManifest(
            'claude',
            'tools',
            variant === 'method' ? (method === 'api_key' ? 'subscription' : 'api_key') : method,
          ),
          identity: { lineage: randomUUID(), attemptId: randomUUID(), turn: '1' },
          opening: laneTurn,
        })
        const answer = await frames.read()
        await worker.running
        assert.strictEqual(
          answer.outcome,
          variant === 'matching' ? 'done' : 'agent_turn_failed',
          method + ' ' + variant,
        )
        assert.deepEqual(runs, variant === 'matching' ? ['ran'] : [], method + ' ' + variant)
      }
    }
  })

  test('a probe after a rotation starts with go probe and resends the recorded command byte for byte', async (t) => {
    for (const kind of ['plain', 'tools'] as LaneKind[]) {
      const world = await laneWorld(t)
      world.keeper.versions.add(V1).add(V2)
      world.keeper.defaults.claude = V1
      await world.offer('claude', kind)
      await world.offer('claude', kind)
      const turn = laneContext(laneManifest('claude', kind))
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const first = await world.started()
      const guest = await rawGuest(first)
      await guest.read()
      // The default moves on, then the turn's connection drops after dispatch.
      world.keeper.defaults.claude = V2
      first.socket.destroy()
      const probe = await world.started()
      assert.strictEqual(probe.selector, 'probe')
      assert.deepEqual([probe.binding.version_id, probe.binding.credential_missing], [null, false])
      const prober = await rawGuest(probe)
      const inspected = await prober.read()
      assert.strictEqual(
        JSON.stringify(inspected.inspectTerminal),
        (turn.children[0] as { command: string }).command,
        kind,
      )
      await prober.send({ terminalOutcome: 'done' })
      assert.strictEqual(await running, undefined, kind)
    }
  })

  test('a probe lost before greeting spends its teardown hold inside the journal budget', async (t) => {
    // Scale the production 30 s hold and 45 s deadline together. A failure at 20 s
    // leaves too little time to start another guest, even with an offer waiting.
    const startedTeardownMs = 3000
    const journalProbeMs = 4500
    for (const dropAfterMs of [0, 2000]) {
      const starts: string[] = []
      let codexStart: number | undefined
      const world = await laneWorld(
        t,
        {
          beforeResolve: async (route, selector) => {
            if (route === 'codex') codexStart = Date.now()
            starts.push(selector)
          },
        },
        { startedTeardownMs, journalProbeMs, peerWaitMs: 5000 },
      )
      world.keeper.versions.add(V1)
      world.keeper.defaults.claude = V1
      for (let i = 0; i < 3; i++) {
        await world.offer('claude', 'plain')
      }
      const turn = laneContext(laneManifest('claude', 'plain'))
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const lane = await world.started()
      const command = await (await rawGuest(lane)).read()
      await journal(world.sessionsRoot, command, 'done')
      lane.socket.destroy()
      const first = await world.started()
      assert.strictEqual(first.selector, 'probe')
      await delay(dropAfterMs)
      const droppedAt = Date.now()
      first.socket.destroy()
      if (dropAfterMs === 0) {
        const retry = await world.started()
        assert.ok(Date.now() - droppedAt >= startedTeardownMs)
        assert.strictEqual(retry.selector, 'probe')
        await realGuest(world, retry)
        assert.strictEqual(await running, undefined)
        assert.deepEqual(starts, ['default', 'probe', 'probe'])
      } else {
        // The Claude check expires inside cleanup. A waiting Codex turn must still
        // get no start line until the same hold expires, even after Claude settles.
        world.keeper.versions.add(V2)
        world.keeper.defaults.codex = V2
        await world.offer('codex', 'plain')
        const other = laneContext(laneManifest('codex', 'plain'))
        const otherRun = settledWith(world.bridge.driver(laneTurn, other.value))
        const result = await Promise.race([
          running,
          delay(startedTeardownMs, 'deadline extended', { ref: false }),
        ])
        assert.ok(result instanceof ResearchReapPendingError, String(result))
        assert.deepEqual(starts, ['default', 'probe'])
        const codex = await world.started()
        assert.ok(codexStart !== undefined && codexStart - droppedAt >= startedTeardownMs)
        assert.strictEqual(codex.binding.route, 'codex')
        const guest = await rawGuest(codex)
        assert.strictEqual((await guest.read()).attemptId, other.value.identity.attemptId)
        await guest.send({ done: true })
        assert.strictEqual(await otherRun, undefined)
        assert.deepEqual(starts, ['default', 'probe', 'default'])
      }
      assert.deepEqual(turn.children, [{ kind: 'vm', command: JSON.stringify(command) }])
    }
  })

  test('a replacement probe has only the time left on the first journal deadline', async (t) => {
    for (const answer of [true, false]) {
      const world = await laneWorld(t, {}, { journalProbeMs: 5000 })
      world.keeper.versions.add(V1)
      world.keeper.defaults.claude = V1
      for (let i = 0; i < 3; i++) {
        await world.offer('claude', 'plain')
      }
      const turn = laneContext(laneManifest('claude', 'plain'))
      const running = settledWith(world.bridge.driver(laneTurn, turn.value))
      const guest = await world.started()
      const command = await (await rawGuest(guest)).read()
      guest.socket.destroy()
      const first = await world.started()
      assert.deepEqual(await (await rawGuest(first)).read(), { inspectTerminal: command })
      // Spend two seconds before dropping the probe. The retry pause costs another second.
      await delay(2000)
      first.socket.destroy()
      const next = await world.started()
      const frames = await rawGuest(next)
      assert.deepEqual(await frames.read(), { inspectTerminal: command })
      if (answer) {
        await frames.send({ terminalOutcome: 'done' })
        assert.strictEqual(await running, undefined)
      } else {
        // At most two seconds remain. A restarted five-second budget would still be waiting.
        const settled = await Promise.race([running, delay(3500, 'still waiting', { ref: false })])
        assert.ok(settled instanceof ResearchReapPendingError, String(settled))
        await closes(next.socket)
      }
      assert.strictEqual(turn.children.length, 1)
    }
  })

  /** Writes the turn's journal with its outcome, as `journalTurn` leaves it once the turn ended. */
  async function journal(sessionsRoot: string, command: Record<string, unknown>, outcome: string) {
    const directory = join(sessionsRoot, command.lineage as string)
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, `${command.attemptId}-${command.turn}`),
      commandDigest(command) + '\n' + outcome + '\n',
    )
  }

  test('an interrupted attempt settles through the exact-journal probe: as recorded, or interrupted from the removal record, never as done', async (t) => {
    for (const kind of ['plain', 'tools'] as LaneKind[]) {
      for (const found of ['journal', 'record', 'neither', 'unreadable'] as const) {
        const world = await laneWorld(t)
        world.keeper.versions.add(V1)
        world.keeper.defaults.claude = V1
        world.keeper.holdRemovals = found === 'neither'
        await world.offer('claude', kind)
        await world.offer('claude', kind)
        const turn = laneContext(laneManifest('claude', kind))
        const running = settledWith(world.bridge.driver(laneTurn, turn.value))
        const first = await world.started()
        // The guest leaves without reading its command.
        await rawGuest(first)
        while (turn.children.length === 0) {
          await delay(10)
        }
        const command = JSON.parse((turn.children[0] as { command: string }).command)
        if (found === 'journal') {
          await journal(world.sessionsRoot, command, 'done')
        } else if (found === 'unreadable') {
          // A directory in place of the journal makes the read fail even when running as root.
          await mkdir(
            join(world.sessionsRoot, command.lineage, `${command.attemptId}-${command.turn}`),
            { recursive: true },
          )
        }
        first.socket.destroy()
        await closes(first.lane)
        // The keeper has removed the run by the time the probe looks, unless held.
        await delay(100)
        const probe = await world.started()
        const serving = realGuest(world, probe).catch((error: NodeJS.ErrnoException) => {
          // guest-main.ts closes a failed guest's connection, so the coordinator can reconcile.
          probe.socket.destroy()
          return error.code
        })
        const settled = await running
        const failure = await serving
        if (found === 'unreadable') {
          assert.strictEqual(failure, 'EISDIR')
        }
        const label = `${kind} ${found}`
        if (found === 'journal') {
          assert.strictEqual(settled, undefined, label)
        } else if (found === 'record') {
          assert.strictEqual(failureCode(settled), 'agent_process_failed', label)
        } else {
          assert.ok(settled instanceof ResearchReapPendingError, label)
        }
      }
    }
  })

  test('a reap after a sign-out starts a probe lane, which mounts nothing and confirms the run removed from its record', async (t) => {
    for (const kind of ['plain', 'tools'] as LaneKind[]) {
      const world = await laneWorld(t)
      const runId = randomUUID()
      const command = {
        protocol,
        attemptId: randomUUID(),
        lineage: randomUUID(),
        turn: '1',
        manifest: laneManifest('claude', kind),
        credential: { route: 'claude', version_id: V1, run_id: runId },
      }
      // Signed out since: nothing to mount.
      world.keeper.defaults.claude = null
      await world.keeper.remove(runId)
      await world.offer('claude', kind)
      const proving = world.bridge.confirmReaped(JSON.stringify(command), AbortSignal.timeout(5000))
      const probe = await world.started()
      assert.strictEqual(probe.selector, 'probe')
      assert.deepEqual([probe.binding.version_id, probe.binding.credential_missing], [null, false])
      const serving = realGuest(world, probe).catch(() => undefined)
      assert.strictEqual(await proving, true, kind)
      await serving
    }
  })

  test("a reap with no removal record for the run isn't confirmed, nor is a command that names no run on a plain route", async (t) => {
    const world = await laneWorld(t)
    const commands = [
      { credential: { route: 'claude', version_id: V1, run_id: randomUUID() } },
      {},
    ].map((extra) => ({
      protocol,
      attemptId: randomUUID(),
      lineage: randomUUID(),
      turn: '1',
      manifest: laneManifest('claude', 'plain'),
      ...extra,
    }))
    for (const command of commands) {
      await world.offer('claude', 'plain')
      const proving = world.bridge.confirmReaped(JSON.stringify(command), AbortSignal.timeout(1500))
      const serving = world
        .started()
        .then((probe) => realGuest(world, probe))
        .catch(() => undefined)
      assert.strictEqual(await proving, false)
      await serving
    }
  })

  test("an older relay's offer and a guest that wasn't started from an offer are refused", async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1)
    world.keeper.defaults.claude = V1
    const older = await world.offer('claude', 'plain', 'bench-lane/1 claude plain\n')
    await closes(older)
    // A guest that connects with TLS at once, as an older relay's ready guest did.
    const socket = connect({
      ...(await pairing(join(world.root, 'bench-guest'))),
      port: world.port,
      host: '127.0.0.1',
      servername: 'bench-coordinator',
    })
    testCleanup(t).after(() => socket.destroy())
    await once(socket, 'secureConnect')
    const frames = new Frames(socket)
    await frames.send({
      ready: protocol,
      terminalProbe: true,
      claudeSubscription: true,
      lane: {
        selector: 'default',
        route: 'claude',
        version_id: V1,
        run_id: randomUUID(),
        credential_missing: false,
      },
    })
    const turn = laneContext(laneManifest('claude', 'plain'))
    const settled = await settledWith(world.bridge.driver(laneTurn, turn.value))
    // No lane of the route was ever admitted: a plain subscription turn waits for login.
    assert.strictEqual(failureCode(settled), 'agent_login_required')
    assert.deepEqual(turn.children, [])
    await closes(socket)
    // The relay's next offer line, from this build, is kept.
    const current = netConnect(world.port, '127.0.0.1')
    testCleanup(t).after(() => current.destroy())
    await once(current, 'connect')
    current.write('bench-lane/2 claude subscription plain\n')
    await delay(200)
    assert.strictEqual(current.destroyed, false)
  })

  test('a guest greets with the version its turn mounted (task 14.2.6)', async (t) => {
    const world = await laneWorld(t)
    world.keeper.versions.add(V2)
    world.keeper.defaults.codex = V2
    await world.offer('codex', 'tools')
    const turn = laneContext(laneManifest('codex', 'tools'))
    const running = settledWith(world.bridge.driver(laneTurn, turn.value))
    const started = await world.started()
    assert.deepEqual(laneGreeting(started).lane, {
      selector: 'default',
      route: 'codex',
      version_id: V2,
      run_id: started.binding.run_id,
      credential_missing: false,
    })
    const guest = await rawGuest(started)
    const command = await guest.read()
    assert.strictEqual((command.credential as LaneBinding).version_id, V2)
    await guest.send({ done: true })
    assert.strictEqual(await running, undefined)
  })
})
