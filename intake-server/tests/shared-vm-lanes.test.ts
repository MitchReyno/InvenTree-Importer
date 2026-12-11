// Lanes started for one credential version (design decision 6): start lines, greetings bound to
// their offer, the turn command's credential, and probes that read the keeper's removal records.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { connect as netConnect } from 'node:net'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { commandDigest } from '#/agents/shared-vm/journal.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'
import { serveGuestTurn, type GuestTurnOptions } from '#/agents/shared-vm/guest-turn.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { closes, guestRoot, pairedGuestSocket } from './support/vm-hops.ts'
import {
  laneContext,
  laneGreeting,
  laneManifest,
  laneTurn,
  laneWorld,
  rawGuest,
  realGuest,
  type LaneBinding,
  type LaneKind,
} from './support/vm-lanes.ts'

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
  assert.equal(started.selector, 'default')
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
  assert.equal(receivedAtRecord, 0)
  assert.equal(turn.children.length, 1)
  assert.deepEqual(turn.children[0], { kind: 'vm', command: JSON.stringify(command) })
  await guest.send({ done: true })
  assert.equal(await running, undefined)
})

test('two waiting attempts of one route across a credential save each claim a peer of their own version', async (t) => {
  const world = await laneWorld(t)
  world.keeper.versions.add(V1).add(V2).add(V3)
  world.keeper.defaults.claude = V1
  await world.offer('claude', 'plain')
  await world.offer('claude', 'plain')
  await world.offer('claude', 'plain')
  const manifest = laneManifest('claude', 'plain')
  const first = laneContext(manifest)
  const firstRun = settledWith(world.bridge.driver(laneTurn, first.value))
  const firstLane = await world.started()
  // A save between the two starts moves the guest default.
  world.keeper.defaults.claude = V2
  const second = laneContext(manifest)
  const secondRun = settledWith(world.bridge.driver(laneTurn, second.value))
  const secondLane = await world.started()
  // A turn that names its version starts its lane with it.
  const third = laneContext(manifest, { credentialVersion: V3 })
  const thirdRun = settledWith(world.bridge.driver(laneTurn, third.value))
  const thirdLane = await world.started()
  assert.deepEqual(
    [firstLane.selector, secondLane.selector, thirdLane.selector],
    ['default', 'default', V3],
  )
  // The later lanes greet first: each still goes to the turn it was started for.
  const guests = []
  for (const lane of [thirdLane, secondLane, firstLane]) {
    guests.push({ lane, frames: await rawGuest(lane) })
  }
  const byAttempt = new Map<string, Record<string, unknown>>()
  for (const { lane, frames } of guests) {
    const command = await frames.read()
    byAttempt.set(command.attemptId as string, {
      version: (command.credential as LaneBinding).version_id,
      run: (command.credential as LaneBinding).run_id,
      lane: lane.binding.run_id,
    })
    await frames.send({ done: true })
  }
  assert.deepEqual(
    [first, second, third].map((turn) => byAttempt.get(turn.value.identity.attemptId)),
    [
      { version: V1, run: firstLane.binding.run_id, lane: firstLane.binding.run_id },
      { version: V2, run: secondLane.binding.run_id, lane: secondLane.binding.run_id },
      { version: V3, run: thirdLane.binding.run_id, lane: thirdLane.binding.run_id },
    ],
  )
  assert.deepEqual(await Promise.all([firstRun, secondRun, thirdRun]), [
    undefined,
    undefined,
    undefined,
  ])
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
  const greeted = rawGuest(started).then(
    async (frames) => frames.read(),
    (error: unknown) => error,
  )
  await closes(started.socket)
  assert.ok((await greeted) instanceof Error)
  assert.deepEqual(second.children, [])
  assert.ok((await secondRun) instanceof SessionCapacityUnavailable)
})

test("a greeting that doesn't name the start line it was started with, or names no lane, is refused", async (t) => {
  for (const greeting of [
    (binding: LaneBinding) => ({ lane: { ...binding, selector: 'probe', version_id: null } }),
    (binding: LaneBinding) => ({ lane: { ...binding, route: 'codex' } }),
    (binding: LaneBinding) => ({ lane: { ...binding, version_id: V2 } }),
    (binding: LaneBinding) => ({ lane: { ...binding, extra: true } }),
    () => ({ lane: undefined }),
  ]) {
    const world = await laneWorld(t)
    world.keeper.versions.add(V1).add(V2)
    world.keeper.defaults.claude = V1
    await world.offer('claude', 'plain')
    const turn = laneContext(laneManifest('claude', 'plain'))
    const running = settledWith(world.bridge.driver(laneTurn, turn.value))
    const started = await world.started()
    const frames = await rawGuest(started, greeting(started.binding))
    await assert.rejects(frames.read())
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
  assert.equal(started.binding.credential_missing, true)
  const frames = await rawGuest(started)
  await assert.rejects(frames.read())
  assert.equal(failureCode(await running), 'agent_login_required')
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
  const options = {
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
  } as unknown as GuestTurnOptions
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
    await assert.rejects(serving, /credential_mismatch/)
    // Nothing ran and nothing was journaled.
    const journals = await readdir(join(root, 'sessions', sent.lineage)).catch(() => [])
    assert.deepEqual(journals, [], JSON.stringify(credential))
  }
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
    assert.equal(probe.selector, 'probe')
    assert.deepEqual([probe.binding.version_id, probe.binding.credential_missing], [null, false])
    const prober = await rawGuest(probe)
    const inspected = await prober.read()
    assert.equal(JSON.stringify(inspected.inspectTerminal), turn.children[0].command, kind)
    await prober.send({ terminalOutcome: 'done' })
    assert.equal(await running, undefined, kind)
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
    for (const found of ['journal', 'record', 'neither'] as const) {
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
      }
      first.socket.destroy()
      await closes(first.lane)
      // The keeper has removed the run by the time the probe looks, unless held.
      await delay(100)
      const probe = await world.started()
      const serving = realGuest(world, probe).catch(() => undefined)
      const settled = await running
      await serving
      const label = `${kind} ${found}`
      if (found === 'journal') {
        assert.equal(settled, undefined, label)
      } else if (found === 'record') {
        assert.equal(failureCode(settled), 'agent_process_failed', label)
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
    assert.equal(probe.selector, 'probe')
    assert.deepEqual([probe.binding.version_id, probe.binding.credential_missing], [null, false])
    const serving = realGuest(world, probe).catch(() => undefined)
    assert.equal(await proving, true, kind)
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
    assert.equal(await proving, false)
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
  t.after(() => socket.destroy())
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
  assert.equal(failureCode(settled), 'agent_login_required')
  assert.deepEqual(turn.children, [])
  await closes(socket)
  // The relay's next offer line, from this build, is kept.
  const current = netConnect(world.port, '127.0.0.1')
  t.after(() => current.destroy())
  await once(current, 'connect')
  current.write('bench-lane/2 claude subscription plain\n')
  await delay(200)
  assert.equal(current.destroyed, false)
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
  assert.equal((command.credential as LaneBinding).version_id, V2)
  await guest.send({ done: true })
  assert.equal(await running, undefined)
})
