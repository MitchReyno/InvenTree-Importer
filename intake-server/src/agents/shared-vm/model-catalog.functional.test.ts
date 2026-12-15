import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { test, describe } from 'vitest'
import { testCleanup, testStep, type TestHooks } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { startSessionBridge, type BridgeCatalogAnswer } from '#/agents/shared-vm/coordinator.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { VersionStore } from './credentials/credential-versions.ts'
import { claudeStatusReader, startStatusService } from './credentials/credential-status.ts'
import { catalogByMethod, keyCatalogReader, keyRunner } from './credentials/api-key.ts'
import { claudeCatalogReader, startCatalogService } from './credentials/credential-catalog.ts'
import {
  CATALOG_PROTOCOL,
  LEGACY_CATALOG_PROTOCOL,
  type GuestCatalogReader,
} from '#/agents/shared-vm/model-catalog.ts'
import { claudeApiModels } from '#/agents/model-catalog/normalise.ts'

useSystemClock()

describe('model-catalog', () => {
  const relay = resolve(import.meta.dirname, '../../../../tooling/deployment/bridge/relay.mjs')
  const token = 'sk-ant-oat01-catalog-sentinel-token'

  // Stands in for Lima and the guest engine, as in the provider status test: each `docker exec`
  // pump runs here against the named container's test socket for the status or catalogue socket.
  const FAKE_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
[ "$1" = docker ] || exit 2
if [ "$2" = exec ]; then
  case "$8" in *catalog.sock) exec node -e "$7" "$SOCKETS/$4.catalog.sock" ;; esac
  # No credential command service runs here.
  case "$8" in *command.sock) exit 1 ;; esac
  exec node -e "$7" "$SOCKETS/$4.sock"
fi
exec sleep 600
`

  const CATALOG_TIMING = { readMs: 6000, peerWaitMs: 500 }

  /** Anthropic's models endpoint as the catalogue container's `fetch` reaches it. */
  type ModelsEndpoint = (headers: Headers, signal: AbortSignal) => Promise<Response>

  /** One page in the shape task 1 recorded (the change's notes.md, "Task 1"). */
  function modelsPage(ids: string[]) {
    return {
      data: ids.map((id) => ({
        type: 'model',
        id,
        display_name: id.replace('claude-', 'Claude '),
        created_at: '2026-10-01T00:00:00Z',
        capabilities: { effort: { supported: true, low: { supported: true } } },
        max_tokens: 128_000,
      })),
      has_more: false,
      first_id: ids[0] ?? null,
      last_id: ids.at(-1) ?? null,
    }
  }

  const MODEL_IDS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001']
  const answerAtOnce: ModelsEndpoint = async () => Response.json(modelsPage(MODEL_IDS))

  interface Topology {
    root: string
    port: number
    bridge: Awaited<ReturnType<typeof startSessionBridge>>
    tokens: VersionStore
    versionId: string
    /** What the models endpoint answers next; each request's headers are recorded. */
    endpoint: { answer: ModelsEndpoint; seen: Headers[] }
  }

  /** A Claude credential service with its status and catalogue endpoints, a bridge and a relay. */
  async function topology(t: TestHooks, readMs = CATALOG_TIMING.readMs): Promise<Topology> {
    // Short: a Unix socket path is limited to about 100 bytes.
    const root = await mkdtemp('/tmp/catalog-')
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const bin = join(root, 'bin')
    const sockets = join(root, 'sockets')
    await Promise.all([mkdir(bin), mkdir(sockets)])
    await writeFile(join(bin, 'limactl'), FAKE_LIMACTL)
    await chmod(join(bin, 'limactl'), 0o755)

    const tokens = new VersionStore(join(root, 'claude-versions', 'token'))
    const versionId = await tokens.createSecret({
      secret: token,
      checked: 'provider',
      modelCount: 3,
    })
    await tokens.setDefault(versionId)
    const endpoint = { answer: answerAtOnce, seen: [] as Headers[] }
    const fetcher: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers)
      endpoint.seen.push(headers)
      return endpoint.answer(headers, init!.signal!)
    }
    const keys = new VersionStore(join(root, 'claude-versions', 'key'))
    const guestPair = join(root, 'bench-guest')
    const status = await startStatusService(
      'claude',
      claudeStatusReader(tokens),
      guestPair,
      join(sockets, 'bench-claude-management.sock'),
      discardLog(),
    )
    const catalog = await startCatalogService(
      'claude',
      catalogByMethod(
        claudeCatalogReader(tokens, fetcher),
        keyCatalogReader('claude', keys, fetcher),
      ),
      guestPair,
      join(sockets, 'bench-claude-catalog.catalog.sock'),
      discardLog(),
    )
    assert.ok(status && catalog)
    testCleanup(t).after(() => status.close())
    testCleanup(t).after(() => catalog.close())

    const port = await freePort()
    const bridge = await startSessionBridge(
      join(root, 'bench-coordinator'),
      port,
      undefined,
      undefined,
      { ...CATALOG_TIMING, readMs },
    )
    testCleanup(t).after(() => bridge.close())
    startRelay(t, bin, sockets, port)
    // The relay's catalogue connection comes up within a few seconds.
    let answer: BridgeCatalogAnswer | undefined
    for (let i = 0; i < 60; i++) {
      answer = await bridge.modelCatalog('claude', versionId)
      if (answer.kind === 'read') {
        break
      }
      await delay(500)
    }
    assert.equal(answer?.kind, 'read')
    endpoint.seen.length = 0
    return { root, port, bridge, tokens, versionId, endpoint }
  }

  test('malformed subscription capabilities are refused before the paired reply', async (t) => {
    const world = await topology(t)
    for (const capabilities of [
      token,
      { effort: token },
      { effort: { supported: true, high: token } },
    ]) {
      world.endpoint.answer = async () =>
        Response.json({
          data: [{ id: MODEL_IDS[0], display_name: 'Claude Opus', capabilities }],
          has_more: false,
        })
      const answer = await world.bridge.modelCatalog(
        'claude',
        world.versionId,
        undefined,
        'subscription',
      )
      assert.deepEqual(answer, { kind: 'failure', failure: 'malformed' })
      assert.ok(!JSON.stringify(answer).includes(token))
    }
  })

  test('a paired catalogue read carries the key method and cannot use a token version', async (t) => {
    const world = await topology(t)
    const keys = new VersionStore(join(world.root, 'claude-versions', 'key'))
    const run = keyRunner(
      'claude',
      keys,
      { retire: async () => 'retired', release: async () => {} },
      async () => Response.json(modelsPage(MODEL_IDS)),
    )
    const key = 'sk-ant-api03-synthetic-claude-key'
    const owner_id = '11111111-1111-4111-8111-111111111111'
    const held = await run({ provider: 'claude', kind: 'key', action: 'check', key, owner_id })
    assert.ok(held.outcome === 'held')
    const read = await world.bridge.modelCatalog('claude', held.version_id, undefined, 'api_key')
    assert.ok(read.kind === 'read')
    assert.equal(read.read.versionId, held.version_id)
    assert.equal(world.endpoint.seen[0]?.get('x-api-key'), key)
    assert.equal(world.endpoint.seen[0]?.get('authorization'), null)
    assert.deepEqual(
      await world.bridge.modelCatalog('claude', world.versionId, undefined, 'api_key'),
      { kind: 'failure', failure: 'signed_out' },
    )
    assert.deepEqual(await world.bridge.modelCatalog('claude', held.version_id), {
      kind: 'failure',
      failure: 'signed_out',
    })
    assert.equal(world.endpoint.seen.length, 1)
    world.endpoint.answer = async () =>
      Response.json({
        ...modelsPage(MODEL_IDS),
        last_id: 'x'.repeat(70000),
        data: modelsPage(MODEL_IDS).data.map((entry) => ({
          ...entry,
          capabilities: {
            effort: { supported: true, low: { supported: true, description: 'x'.repeat(70000) } },
          },
        })),
      })
    const withoutCursor = await world.bridge.modelCatalog(
      'claude',
      held.version_id,
      undefined,
      'api_key',
    )
    assert.ok(withoutCursor.kind === 'read')
    assert.deepEqual(withoutCursor.read, read.read)
    world.endpoint.answer = async () =>
      Response.json({
        data: [{ id: key.slice(0, 16), display_name: key.slice(16) }],
        has_more: false,
      })
    assert.deepEqual(
      await world.bridge.modelCatalog('claude', held.version_id, undefined, 'api_key'),
      { kind: 'failure', failure: 'malformed' },
    )

    for (const width of [9, 1]) {
      await testStep(t, 'key fragments interspersed with ordinary names: ' + width, async () => {
        const chunks = Array.from({ length: Math.ceil(key.length / width) }, (_, i) =>
          key.slice(i * width, (i + 1) * width),
        )
        world.endpoint.answer = async () =>
          Response.json({
            data: chunks.flatMap((display_name, i) => [
              { id: 'model-' + i, display_name },
              { id: 'ordinary-' + i, display_name: 'Ordinary model ' + i },
            ]),
            has_more: false,
          })
        assert.deepEqual(
          await world.bridge.modelCatalog('claude', held.version_id, undefined, 'api_key'),
          { kind: 'failure', failure: 'malformed' },
        )
      })
    }
    for (const capabilities of [[], 'invalid', 1]) {
      await testStep(t, 'malformed capabilities: ' + JSON.stringify(capabilities), async () => {
        world.endpoint.answer = async () =>
          Response.json({
            data: [{ id: MODEL_IDS[0], display_name: 'Claude Opus', capabilities }],
            has_more: false,
          })
        assert.deepEqual(
          await world.bridge.modelCatalog('claude', held.version_id, undefined, 'api_key'),
          { kind: 'failure', failure: 'malformed' },
        )
      })
    }
  })

  /** An answer held until `release`, which ends with the request's signal like a real fetch. */
  function heldAnswer() {
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const asked = new Promise<void>((resolve) => (started = resolve))
    const answer: ModelsEndpoint = (_headers, signal) =>
      new Promise((resolve, reject) => {
        started()
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        void released.then(() => resolve(Response.json(modelsPage(MODEL_IDS))))
      })
    return { answer, asked, release }
  }

  function startRelay(t: TestHooks, bin: string, sockets: string, port: number) {
    const child = spawn(
      process.execPath,
      [relay, 'bench-agent-test', String(port), '/guest', 'runner:test'],
      {
        detached: true,
        stdio: 'ignore',
        env: {
          PATH: bin + ':' + process.env.PATH,
          SOCKETS: sockets,
          INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
        },
      },
    )
    testCleanup(t).after(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        /* Already gone. */
      }
    })
  }

  test(
    'a catalogue read through the real relay answers while status reads keep their deadline',
    { timeout: 120000 },
    async (t) => {
      const world = await topology(t, 15_000)
      const held = heldAnswer()
      world.endpoint.answer = held.answer

      let readSettled = false
      const reading = world.bridge.modelCatalog('claude', world.versionId).finally(() => {
        readSettled = true
      })
      // The endpoint holds its reply until released, so the read is surely still running.
      await held.asked
      // The relay's second catalogue connection answers another read meanwhile; it may still be
      // coming up, so a failed read is asked again while the first stays held.
      world.endpoint.answer = answerAtOnce
      let during = await world.bridge.modelCatalog('claude', world.versionId)
      for (let i = 0; i < 3 && during.kind !== 'read'; i++) {
        during = await world.bridge.modelCatalog('claude', world.versionId)
      }
      assert.equal(during.kind, 'read')
      const statusStarted = performance.now()
      const status = await world.bridge.providerStatus()
      assert.ok(performance.now() - statusStarted < 1800)
      assert.equal(status.claude.state, 'saved')
      // Both answered while the read was held, so they ran beside it.
      assert.equal(readSettled, false)
      held.release()
      const answer = await reading
      assert.ok(answer.kind === 'read', JSON.stringify(answer))
      assert.equal(answer.read.versionId, world.versionId)
      assert.equal(answer.read.source, 'api')
      assert.equal(answer.read.cliVersion, null)
      assert.deepEqual(
        claudeApiModels(answer.read.raw as unknown[]).map((model) => model.id),
        MODEL_IDS,
      )
      // The token went to the models endpoint as a Bearer credential, and nowhere in the answer.
      for (const headers of world.endpoint.seen) {
        assert.equal(headers.get('authorization'), `Bearer ${token}`)
      }
      assert.ok(!JSON.stringify(answer).includes('sentinel'))
    },
  )

  test(
    'a read names its version: one the guest no longer holds is signed out',
    { timeout: 120000 },
    async (t) => {
      const world = await topology(t)
      const replacement = await world.tokens.createSecret({
        secret: 'sk-ant-oat01-replacement-sentinel',
        checked: 'provider',
        modelCount: 3,
      })
      await world.tokens.setDefault(replacement)
      await world.tokens.remove(world.versionId, { allowDefault: true })
      assert.deepEqual(await world.bridge.modelCatalog('claude', world.versionId), {
        kind: 'failure',
        failure: 'signed_out',
      })
      assert.equal(world.endpoint.seen.length, 0)
      const answer = await world.bridge.modelCatalog('claude', replacement)
      assert.ok(answer.kind === 'read' && answer.read.versionId === replacement)
    },
  )

  test(
    'a read that runs out of time answers timeout, and its connection is kept',
    { timeout: 120000 },
    async (t) => {
      const world = await topology(t)
      world.endpoint.answer = heldAnswer().answer
      const started = performance.now()
      const answer = await world.bridge.modelCatalog('claude', world.versionId)
      assert.deepEqual(answer, { kind: 'failure', failure: 'timeout' })
      assert.ok(performance.now() - started < CATALOG_TIMING.readMs + 500)
      // The connection was kept: the next read answers.
      world.endpoint.answer = answerAtOnce
      assert.equal((await world.bridge.modelCatalog('claude', world.versionId)).kind, 'read')
    },
  )

  test(
    'an oversized answer, an outdated guest and an absent VM are refused with fixed codes',
    { timeout: 120000 },
    async (t) => {
      const root = await mkdtemp('/tmp/catalog-limits-')
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const port = await freePort()
      const bridge = await startSessionBridge(
        join(root, 'bench-coordinator'),
        port,
        undefined,
        undefined,
        CATALOG_TIMING,
      )
      testCleanup(t).after(() => bridge.close())
      const versionId = 'd4'.repeat(16)
      // Nothing paired is connected.
      assert.deepEqual(await bridge.modelCatalog('codex', versionId), {
        kind: 'failure',
        failure: 'vm_unreachable',
      })

      // An older image's catalogue connection greets with version 1 and is refused.
      const older = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      testCleanup(t).after(() => older.destroy())
      older.on('error', () => older.destroy())
      await once(older, 'secureConnect')
      await new Frames(older).send({ ready: LEGACY_CATALOG_PROTOCOL, provider: 'codex' })
      await once(older, 'close')
      assert.deepEqual(await bridge.modelCatalog('codex', versionId, undefined, 'api_key'), {
        kind: 'failure',
        failure: 'guest_outdated',
      })

      // A catalogue peer that never answers: an already-ended request sends it nothing, and a
      // live one gives up at its deadline and closes the connection.
      const silent = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      testCleanup(t).after(() => silent.destroy())
      await once(silent, 'secureConnect')
      await new Frames(silent).send({ ready: CATALOG_PROTOCOL, provider: 'claude' })
      let received = 0
      silent.on('data', () => received++)
      await delay(200)
      assert.deepEqual(await bridge.modelCatalog('claude', versionId, AbortSignal.abort()), {
        kind: 'failure',
        failure: 'timeout',
      })
      await delay(100)
      assert.equal(received, 0)
      const asked = performance.now()
      assert.deepEqual(await bridge.modelCatalog('claude', versionId), {
        kind: 'failure',
        failure: 'timeout',
      })
      assert.ok(performance.now() - asked < CATALOG_TIMING.readMs + 500)
      await delay(100)
      assert.ok(received > 0)
      assert.ok(silent.destroyed || silent.readableEnded)

      // A guest reader whose list exceeds the frame: the guest answers malformed, never a cut list.
      const huge: GuestCatalogReader = {
        read: async (_signal, read) => ({
          versionId: read,
          source: 'cli',
          cliVersion: '0.166.0',
          raw: [
            {
              data: Array.from({ length: 2000 }, (_unused, i) => ({
                id: `m-${i}-${'x'.repeat(30)}`,
              })),
            },
          ],
        }),
      }
      const socket = join(root, 'catalog.sock')
      const server = await startCatalogService(
        'codex',
        huge,
        join(root, 'bench-guest'),
        socket,
        discardLog(),
      )
      assert.ok(server)
      testCleanup(t).after(() => server.close())
      const { connect: connectNet } = await import('node:net')
      const pump = connectNet(socket)
      const coordinator = connectNet(port, '127.0.0.1')
      testCleanup(t).after(() => {
        pump.destroy()
        coordinator.destroy()
      })
      pump.pipe(coordinator).pipe(pump)
      let answer: BridgeCatalogAnswer | undefined
      for (let i = 0; i < 40; i++) {
        answer = await bridge.modelCatalog('codex', versionId)
        if (answer.kind !== 'failure' || answer.failure !== 'guest_outdated') {
          break
        }
        await delay(100)
      }
      // The current connection cleared the outdated mark.
      assert.deepEqual(answer, { kind: 'failure', failure: 'malformed' })
    },
  )
})
