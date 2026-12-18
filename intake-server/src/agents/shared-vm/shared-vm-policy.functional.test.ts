import { useSystemClock } from '#test/support/clocks.ts'
import { createServer as httpServer } from 'node:http'
import { evidenceFormatHeader } from './evidence/evidence-release.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup, testStep, type TestHooks } from '@invimport/test-kit'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as netConnect, createServer, type AddressInfo, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import type { TLSSocket } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import {
  laneContext,
  laneGuest,
  laneManifest,
  laneOffer,
  laneTurn,
} from '#test/support/vm-lanes.ts'
import { GUEST_LANE } from '#test/support/vm-hops.ts'
import sharp from 'sharp'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { transaction } from '#/db/database.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { startMcpProxy } from '#/agents/shared-vm/mcp-proxy.ts'
import { leadSession, lotSession, seedPhoto, triggeredLeads } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { sealed } from '#/processing/model.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn } from './turns/guest-turn.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import type { nativeTurn } from './turns/native-turn.ts'
import { Frames, protocol } from '#/agents/shared-vm/frames.ts'

useSystemClock()

describe('shared-vm-policy', () => {
  const protectedHosts = ['127.0.0.1', 'inventory.example.com']

  type Fixture = Awaited<ReturnType<typeof processingFixture>>
  type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

  const SELECTION = { provider: 'claude', authentication: 'subscription', model: 'haiku' } as const

  /** A tool server for the turn; `releaseView` takes a `/7` view's release in the runner's place. */
  type TurnToolServer = Awaited<ReturnType<typeof startSessionToolServer>> & {
    releaseView?: (viewSeq: string) => void
  }

  /** A queued `/4` Examine lead, sealed by the Examine trigger from the saved selection. */
  async function queuedLead(fixture: Fixture, capture: Capture) {
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: SELECTION,
        web: { public_pages: false, prefer_datasheets: false },
      }),
    )
    const [lead] = await triggeredLeads(fixture, [capture.batch.id])
    return lead
  }

  /**
   * One tool turn from a real coordinator to the real supervisor handler, with a fake provider:
   * a `/4` Examine lead's, or a `/3` lot session's for the deferred citation only `/3` has.
   */
  async function pairedToolTurn(
    t: TestHooks,
    guest: (root: string) => { policyPath: string; runNative: typeof nativeTurn },
    setup?: (
      fixture: Fixture,
      capture: Capture,
      job: string,
      root: string,
    ) => Promise<TurnToolServer>,
    profileId: 'shared-vm-agent/3' | 'shared-vm-agent/4' = 'shared-vm-agent/4',
  ) {
    const own = ownedResources(t)
    const root = await mkdtemp(join(tmpdir(), 'bench-policy-'))
    own(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    // Apart from the host runner's own sessions directory under the same root.
    const sessionsRoot = join(root, 'guest-sessions')
    await mkdir(join(root, 'reap'))
    await mkdir(join(root, 'policy'))
    const fixture = await processingFixture({ profileId })
    own(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const { job, attempt } =
      profileId === 'shared-vm-agent/4'
        ? await queuedLead(fixture, capture)
        : await lotSession(fixture, capture, capture.packetA, {
            state: 'queued',
            profile: { id: profileId, agent: SELECTION, settingsRevision: '1' },
          })
    const toolServer = await setup?.(fixture, capture, job, root)
    if (toolServer) {
      own(() => toolServer.close())
    }
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts,
      confirmEvidence: toolServer?.confirmEvidence,
    })
    own(async () => {
      bridge.close()
    })
    const releaseView = toolServer?.releaseView
    const driver: SessionDriver = releaseView
      ? (turn, context) =>
          bridge.driver(turn, { ...context, releaseView: async (seq) => releaseView(seq) })
      : bridge.driver
    const session = ownedTask(own, (signal) =>
      runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            stateRoot: root,
            env: {},
            claudeExecutable: '/unused',
            codexExecutable: '/unused',
          },
          toolUrl: toolServer?.url ?? 'http://127.0.0.1:1',
          drivers: { [profileId]: driver },
        },
        attempt,
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      ),
    )
    // The guest its lane started for this turn.
    const { socket, binding: lane } = await laneGuest(t, { port, root }, 'claude', 'tools')
    own(async () => {
      socket.destroy()
    })
    const { policyPath, runNative } = guest(root)
    await serveGuestTurn(socket, {
      lane,
      provider: 'claude',
      isolated: true,
      reapProof: true,
      sessionsRoot,
      reapPath: join(root, 'reap', 'turn'),
      policyPath,
      runNative,
    })
    const result = await session
    const [lineage] = await readdir(sessionsRoot)
    const [journal] = await readdir(join(sessionsRoot, lineage))
    const recorded = await readFile(join(sessionsRoot, lineage, journal), 'utf8')
    const {
      rows: [retained],
    } = await fixture.db.pool.query<{ session_state: string; slots: string }>(
      `SELECT s.session_state, (SELECT count(*) FROM agent_slot WHERE attempt_id = $1) AS slots
       FROM agent_session s WHERE s.attempt_id = $1`,
      [attempt],
    )
    const failures = await fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1",
      [attempt],
    )
    return {
      outcome: recorded.split('\n')[1],
      result,
      sessionState: retained.session_state,
      slotHeld: retained.slots !== '0',
      failureCodes: failures.rows.map((row) => row.code),
    }
  }

  test(
    'only a released VM fetch permits a subsequent proposal through the coordinator',
    { timeout: 60000 },
    async (t) => {
      let evidence: { evidence_id: string; version_id: string }
      let subject: string
      const original = await sharp({
        create: { width: 24, height: 12, channels: 3, background: 'blue' },
      })
        .png()
        .toBuffer()
      const preview = await sharp(original).png({ compressionLevel: 9 }).toBuffer()
      const { outcome } = await pairedToolTurn(
        t,
        (root) => ({
          policyPath: join(root, 'policy', 'policy.json'),
          runNative: async (_context, _opening, request) => {
            await request({ provider: { providerSessionId: randomUUID(), actualModel: 'haiku' } })
            let id = 0
            const provider = new EventEmitter()
            const prepared = once(provider, 'prepared')
            const disconnected = once(provider, 'disconnected')
            let loseResponse = true
            let proxy = await startMcpProxy(
              async (operation) => {
                const reply = await request(operation)
                if (loseResponse && operation.mcp) {
                  loseResponse = false
                  provider.emit('prepared')
                  await disconnected
                }
                return reply
              },
              true,
              'file',
            )
            const call = async (name: string, args: unknown) => {
              const response = await fetch(proxy.toolUrl, {
                method: 'POST',
                headers: { authorization: 'Bearer ' + proxy.capability },
                body: JSON.stringify({
                  jsonrpc: '2.0',
                  id: ++id,
                  method: 'tools/call',
                  params: { name, arguments: args },
                }),
              })
              assert.strictEqual(response.status, 200)
              return (await response.json()).result
            }
            const source = {
              kind: 'media_version',
              ...evidence,
              sha256: createHash('sha256').update(original).digest('hex'),
            }
            const propose = async () =>
              (
                await call('propose', {
                  proposal: {
                    schema_version: 'bench-intake-proposal/5',
                    subject_id: subject,
                    summary: 'Observed quantity',
                    sources: [source],
                    quantity: { value: '20', status: 'estimated' },
                    relies_on: { fields: ['quantity'], sources: [source] },
                  },
                })
              ).structuredContent
            try {
              const failed = expect(call('fetch_evidence', evidence)).rejects.toThrow()
              await prepared
              await proxy.close()
              await failed
              proxy = await startMcpProxy(request, true, 'file')
              provider.emit('disconnected')
              assert.strictEqual((await propose()).error, 'source_not_delivered')
              const result = await call('fetch_evidence', evidence)
              assert.deepEqual(await readFile(result.structuredContent.local_file.path), original)
              assert.strictEqual((await propose()).ok, true)
            } finally {
              provider.emit('disconnected')
              await proxy.close()
            }
          },
        }),
        async (fixture, capture, job, root) => {
          const store = await BlobStore.initialize(
            join(await realpath(root), 'blobs'),
            await readMediaStoreIdentity(fixture.db.pool),
          )
          await transaction(fixture.db.pool, async (client) => {
            await store.publish(client, original)
            await store.publish(client, preview)
          })
          const photo = await seedPhoto(
            fixture,
            capture.batch.id,
            { width: 24, height: 12 },
            'Test photo',
            0,
            { original, preview },
          )
          subject = capture.packetA.id
          evidence = { evidence_id: photo.evidence, version_id: photo.version }
          await fixture.db.pool.query(
            "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,1,'evidence',$3,$4)",
            [randomUUID(), job, evidence, photo.version],
          )
          return startSessionToolServer({
            pool: fixture.runner.pool,
            config: fixture.config,
            store,
            evidenceImage: 'original',
          })
        },
        // The coordinator's deferred citation and whole-original delivery exist only on `/3`.
        'shared-vm-agent/3',
      )
      assert.strictEqual(outcome, 'done')
    },
  )

  test(
    'only explicitly legacy preview bytes can omit a rendition digest across a paired bridge',
    { timeout: 60000 },
    async (t) => {
      let format = 'current'
      let grants = 0
      const bytes = Buffer.from('preview')
      const version = randomUUID()
      const viewSeq = '7'
      const { outcome } = await pairedToolTurn(
        t,
        (root) => ({
          policyPath: join(root, 'policy', 'policy.json'),
          runNative: async (_context, _opening, request) => {
            const proxy = await startMcpProxy(request, true, 'file')
            try {
              const fetchPhoto = () =>
                fetch(proxy.toolUrl, {
                  method: 'POST',
                  headers: { authorization: 'Bearer ' + proxy.capability },
                  body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name: 'fetch_evidence', arguments: {} },
                  }),
                })
              assert.strictEqual((await fetchPhoto()).status, 502)
              assert.strictEqual(grants, 0)
              format = 'legacy'
              const response = await fetchPhoto()
              assert.strictEqual(response.status, 200)
              const result = (await response.json()).result
              assert.deepEqual(await readFile(result.structuredContent.local_file.path), bytes)
              await proxy.flush()
            } finally {
              await proxy.close()
            }
          },
        }),
        async () => {
          const encoder = httpServer((req, res) => {
            req.resume()
            res
              .writeHead(200, {
                'content-type': 'application/json',
                [evidenceFormatHeader]: format,
              })
              .end(
                JSON.stringify({
                  id: 1,
                  result: {
                    structuredContent: {
                      ok: true,
                      // A `/7` fetch names the view it recorded (handlers.service.ts,
                      // `fetchEvidenceImage`), which the coordinator releases by.
                      view_seq: viewSeq,
                      source: {
                        kind: 'media_version',
                        version_id: version,
                        sha256: '0'.repeat(64),
                      },
                      pages: [{ page: 1, width: 1, height: 1 }],
                    },
                    content: [
                      { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') },
                    ],
                  },
                }),
              )
          })
          encoder.listen(0, '127.0.0.1')
          await once(encoder, 'listening')
          return {
            url: 'http://127.0.0.1:' + (encoder.address() as AddressInfo).port + '/mcp',
            confirmEvidence: () => assert.fail('a /7 view is released by its view_seq'),
            releaseView: (seq) => {
              assert.strictEqual(seq, viewSeq)
              grants++
            },
            close: async () => {
              encoder.close()
            },
          }
        },
      )
      assert.strictEqual(outcome, 'done')
      assert.strictEqual(grants, 1)
    },
  )

  test(
    'the supervisor publishes the coordinator’s protected hosts before the provider starts',
    { timeout: 60000 },
    async (t) => {
      const seen: unknown[] = []
      const { outcome } = await pairedToolTurn(t, (root) => {
        const policyPath = join(root, 'policy', 'policy.json')
        return {
          policyPath,
          runNative: async () => {
            seen.push(JSON.parse(await readFile(policyPath, 'utf8')))
          },
        }
      })
      assert.deepEqual(seen, [
        { version: 2, route: 'claude', public_pages: false, protected_hosts: protectedHosts },
      ])
      assert.strictEqual(outcome, 'done')
    },
  )

  describe('a tool-policy refusal in the VM keeps its code through the journal and the coordinator', () => {
    for (const code of ['agent_tool_refused', 'agent_policy_refused']) {
      test(code, { timeout: 60000 }, async (t) => {
        const { outcome, result, failureCodes } = await pairedToolTurn(t, (root) => ({
          policyPath: join(root, 'policy', 'policy.json'),
          runNative: async () => {
            throw new NativeSessionError(code)
          },
        }))
        assert.strictEqual(outcome, code)
        assert.strictEqual(result, 'failed')
        assert.deepEqual(failureCodes, [code])
      })
    }
  })

  test(
    'a policy the supervisor cannot write is a recorded failure and the provider never starts',
    { timeout: 60000 },
    async (t) => {
      let starts = 0
      const { outcome, result, sessionState, slotHeld } = await pairedToolTurn(t, (root) => ({
        policyPath: join(root, 'missing-directory', 'policy.json'),
        runNative: async () => {
          starts++
        },
      }))
      assert.strictEqual(starts, 0)
      assert.strictEqual(outcome, 'agent_turn_failed')
      // The coordinator settles the attempt as failed and gives its slot back.
      assert.strictEqual(result, 'failed')
      assert.strictEqual(sessionState, 'failed')
      assert.strictEqual(slotHeld, false)
    },
  )

  test(
    'a bridge started without protected hosts refuses tool turns',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'bench-no-hosts-'))
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), await freePort())
      own(async () => {
        bridge.close()
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await queuedLead(fixture, capture)
      const result = await ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/4': bridge.driver },
          },
          attempt,
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        ),
      )
      const {
        rows: [retained],
      } = await fixture.db.pool.query<{ session_state: string; slots: string }>(
        `SELECT s.session_state, (SELECT count(*) FROM agent_slot WHERE attempt_id = $1) AS slots
         FROM agent_session s WHERE s.attempt_id = $1`,
        [attempt],
      )
      assert.strictEqual(result, 'failed')
      assert.strictEqual(retained.session_state, 'failed')
      assert.strictEqual(retained.slots, '0')
    },
  )

  test(
    'a malformed protected-host list is refused before the supervisor writes anything',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'bench-bad-hosts-'))
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      // Apart from the host runner's own sessions directory under the same root.
      const sessionsRoot = join(root, 'guest-sessions')
      await mkdir(join(root, 'reap'))
      await mkdir(join(root, 'policy'))
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const port = await freePort()
      // The coordinator passes its list through; the supervisor is the one that must refuse it.
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
        protectedHosts: ['Not A Host'],
      })
      own(async () => {
        bridge.close()
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await queuedLead(fixture, capture)
      const stop = new AbortController()
      const session = ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/4': bridge.driver },
          },
          attempt,
          AbortSignal.any([signal, stop.signal, AbortSignal.timeout(30000)]),
        ),
      )
      // The guest its lane started for this turn.
      const { socket, binding: lane } = await laneGuest(t, { port, root }, 'claude', 'tools')
      own(async () => {
        socket.destroy()
      })
      let starts = 0
      try {
        await expect(
          serveGuestTurn(socket, {
            lane,
            provider: 'claude',
            isolated: true,
            reapProof: true,
            sessionsRoot,
            reapPath: join(root, 'reap', 'turn'),
            policyPath: join(root, 'policy', 'policy.json'),
            runNative: async () => {
              starts++
            },
          }),
        ).rejects.toThrow(/invalid_turn/)
        assert.strictEqual(starts, 0)
        assert.deepEqual(await readdir(join(root, 'policy')), [])
        assert.deepEqual(await readdir(join(root, 'reap')), [])
        assert.strictEqual(await readdir(sessionsRoot).catch(() => 'absent'), 'absent')
      } finally {
        // Aborting the turn starts the coordinator's removal proof, which waits out 45s and
        // does not follow the turn signal. Ending those waits is what closing the bridge does.
        // A failed assertion still has to end them, or teardown sits on that proof.
        socket.destroy()
        stop.abort()
        bridge.endProofWaits()
        await session.catch(() => undefined)
      }
    },
  )

  test(
    'a malformed opening is refused before the supervisor writes anything',
    { timeout: 60000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'bench-bad-opening-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      testCleanup(t).after(() => fixture.dispose())
      const capture = await fixture.seedCapture()
      const { attempt } = await queuedLead(fixture, capture)
      const {
        rows: [retained],
      } = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
        `SELECT i.manifest_bytes, i.manifest_digest
         FROM processing_attempt a JOIN processing_input i ON i.id = a.input_id
        WHERE a.id = $1`,
        [attempt],
      )
      const manifest = decodeSessionInput(retained.manifest_bytes, retained.manifest_digest)
      const valid = { text: 'Lot packet A', instructions: '', tools: [] }
      for (const [label, opening] of [
        ['text that is not a string', { ...valid, text: 42 }],
        ['a resume that is not a string', { ...valid, resume: 42 }],
        ['an empty resume', { ...valid, resume: '' }],
        ['missing evidence confirmation', { ...valid, evidenceRelease: undefined }],
      ] as const) {
        await testStep(t, label, async (t) => {
          const turnRoot = join(root, label.replaceAll(' ', '-'))
          const sessionsRoot = join(turnRoot, 'guest-sessions')
          await mkdir(join(turnRoot, 'reap'), { recursive: true })
          await mkdir(join(turnRoot, 'policy'))
          // The coordinator end of a plain local connection, sending a command it would never build.
          const listener = createServer()
          listener.listen(0, '127.0.0.1')
          await once(listener, 'listening')
          testCleanup(t).after(() => listener.close())
          const accepted = once(listener, 'connection')
          const guest = netConnect((listener.address() as AddressInfo).port, '127.0.0.1')
          testCleanup(t).after(() => guest.destroy())
          const [coordinator] = (await accepted) as [Socket]
          testCleanup(t).after(() => coordinator.destroy())
          const frames = new Frames(coordinator)
          const coordinatorSide = (async () => {
            await frames.read()
            await frames.send({
              protocol,
              lineage: randomUUID(),
              attemptId: attempt,
              turn: '1',
              manifest,
              protected_hosts: [],
              evidenceRelease: 1,
              ...opening,
            })
          })()
          let starts = 0
          await expect(
            serveGuestTurn(guest as unknown as TLSSocket, {
              lane: { ...GUEST_LANE, route: 'claude', version_id: 'f'.repeat(32) },
              provider: 'claude',
              isolated: true,
              reapProof: true,
              sessionsRoot,
              reapPath: join(turnRoot, 'reap', 'turn'),
              policyPath: join(turnRoot, 'policy', 'policy.json'),
              runNative: async () => {
                starts++
              },
            }),
          ).rejects.toThrow(
            label === 'missing evidence confirmation'
              ? /runner_evidence_release_unsupported/
              : /invalid_opening/,
          )
          await coordinatorSide
          assert.strictEqual(starts, 0)
          assert.deepEqual(await readdir(join(turnRoot, 'policy')), [])
          assert.deepEqual(await readdir(join(turnRoot, 'reap')), [])
          assert.strictEqual(await readdir(sessionsRoot).catch(() => 'absent'), 'absent')
        })
      }
    },
  )

  test(
    'a tool-worker peer that cannot publish turn policy is dropped before any command',
    { timeout: 30000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'bench-old-peer-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      // A refused greeting holds further starts on that bridge for the teardown interval.
      // Give each incompatible greeting its own bridge so they are tested independently.
      for (const turnPolicy of [undefined, true]) {
        const port = await freePort()
        const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
          protectedHosts,
        })
        testCleanup(t).after(() => bridge.close())
        const offered = await laneOffer(t, { port, root }, 'claude', 'tools')
        const stop = new AbortController()
        const turn = laneContext(laneManifest('claude', 'tools'), { signal: stop.signal })
        const running = bridge.driver(laneTurn, turn.value).catch(() => undefined)
        const { socket, binding: lane } = await offered.started
        testCleanup(t).after(() => socket.destroy())
        const received: Buffer[] = []
        socket.on('data', (bytes: Buffer) => received.push(bytes))
        const frames = new Frames(socket)
        // The greeting of a supervisor from before turn policies existed.
        await frames.send({
          ready: protocol,
          reapProof: true,
          terminalProbe: true,
          builtinTools: true,
          turnPolicy,
          evidenceFiles: true,
          claudeSubscription: true,
          lane,
        })
        await once(socket, 'close')
        assert.deepEqual(received, [])
        stop.abort()
        await running
        assert.deepEqual(turn.children, [])
      }
    },
  )

  /** A worker that refuses its configuration exits within seconds; longer means it hung. */
  const WORKER_EXIT_TIMEOUT_MS = 20000

  const validOrigins = 'http://127.0.0.1:4330,https://inventory.example.com'

  interface Misconfiguration {
    label: string
    /** The refusal code the worker reports. */
    code: string
    /** Environment overrides, after any files or listeners the case needs. */
    prepare: (
      root: string,
      t: TestHooks,
      fixture: Awaited<ReturnType<typeof processingFixture>>,
    ) => Promise<Record<string, string>>
  }

  const misconfigurations: Misconfiguration[] = [
    {
      label: 'without protected origins',
      code: 'session_agent_configuration_required',
      prepare: async () => ({}),
    },
    {
      label: 'with a bridge port it cannot use',
      code: 'session_agent_configuration_required',
      prepare: async () => ({ INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins, INTAKE_VM_PORT: 'x' }),
    },
    {
      label: 'without its pairing files',
      code: 'session_agent_startup_refused',
      prepare: async () => ({ INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins }),
    },
    {
      label: 'whose pairing CA is not a certificate',
      code: 'session_agent_startup_refused',
      prepare: async (root) => {
        await pairedCertificates(root)
        await writeFile(join(root, 'bench-coordinator', 'ca.pem'), 'not a certificate\n')
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
        }
      },
    },
    {
      label: 'whose bridge port is already in use',
      code: 'session_agent_startup_refused',
      prepare: async (root, t) => {
        await pairedCertificates(root)
        const port = await freePort()
        const holder = createServer()
        holder.listen(port, '127.0.0.1')
        await once(holder, 'listening')
        testCleanup(t).after(() => holder.close())
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_VM_PORT: String(port),
        }
      },
    },
    {
      label: 'without a scheduler database',
      code: 'agent_database_required',
      // Everything else is valid, so the worker would otherwise go on to recover sessions.
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: '',
        }
      },
    },
    {
      label: 'whose scheduler database names another host',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/dbos?host=192.0.2.10',
        }
      },
    },
    {
      label: 'whose scheduler database the driver cannot parse',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/%C3',
        }
      },
    },
    {
      label: 'whose scheduler database has no user',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://127.0.0.1:5432/dbos',
        }
      },
    },
    {
      label: 'whose scheduler database port is out of range',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://dbos@127.0.0.1/dbos?port=65536',
        }
      },
    },
    {
      label: 'whose scheduler database name decodes to a NUL',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgres://dbos@127.0.0.1:5432/%00',
        }
      },
    },
    {
      label: 'whose scheduler database options decode to a NUL',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL:
            'postgres://dbos@127.0.0.1:5432/dbos?application_name=bench%00intake',
        }
      },
    },
    {
      label: 'whose scheduler database authority is a socket path',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL:
            'postgres://dbos@%2Ffixture/scheduler_db?host=127.0.0.1',
        }
      },
    },
    {
      label: 'whose scheduler database name is longer than DBOS allows',
      code: 'local_agent_database_required',
      prepare: async (root) => {
        await pairedCertificates(root)
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: `postgres://bench@127.0.0.1/${'s'.repeat(64)}`,
        }
      },
    },
    {
      label: 'whose scheduler database rejects its credentials',
      code: 'session_agent_startup_refused',
      prepare: async (root, _t, fixture) => {
        await pairedCertificates(root)
        const rejected = new URL(fixture.scheduler.url)
        rejected.password = 'not-the-password'
        return {
          INTAKE_AGENT_PROTECTED_ORIGINS: validOrigins,
          INTAKE_VM_PAIR: join(root, 'bench-coordinator'),
          INTAKE_AGENT_SCHEDULER_DATABASE_URL: rejected.toString(),
        }
      },
    },
  ]

  for (const misconfiguration of misconfigurations) {
    test(
      `a VM tool worker ${misconfiguration.label} refuses before it recovers retained sessions`,
      { timeout: 60000 },
      async (t) => {
        let worker: ChildProcess | undefined
        // Settles once the worker exits or fails to start, whichever comes first.
        let finished: Promise<{ code: number | null } | { error: Error }> | undefined
        let root: string | undefined
        const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
        // One ordered teardown: the worker is reaped before its database is dropped.
        testCleanup(t).after(async () => {
          if (worker && finished && worker.exitCode === null && worker.signalCode === null) {
            worker.kill('SIGKILL')
            const reaped = await Promise.race([
              finished,
              delay(WORKER_EXIT_TIMEOUT_MS).then(() => undefined),
            ])
            // An unreaped worker keeps its database: dropping it under a live child is worse.
            assert.ok(reaped, 'the worker was not reaped after SIGKILL')
          }
          await fixture.dispose()
          if (root) {
            await rm(root, { recursive: true, force: true })
          }
        })
        const capture = await fixture.seedCapture()
        const { attempt } = await leadSession(fixture, capture, {
          state: 'running',
          profile: { id: 'shared-vm-agent/4', agent: SELECTION, settingsRevision: '1' },
        })
        const stateOf = async () =>
          (
            await fixture.db.pool.query<{ session_state: string }>(
              'SELECT session_state FROM agent_session WHERE attempt_id=$1',
              [attempt],
            )
          ).rows[0]?.session_state
        const before = await stateOf()
        root = await mkdtemp(join(tmpdir(), 'bench-worker-origins-'))
        const stateRoot = join(root, 'state')
        await mkdir(stateRoot, { mode: 0o700 })
        const overrides = await misconfiguration.prepare(root, t, fixture)
        const spawned = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            fileURLToPath(new URL('../session/session-worker-main.ts', import.meta.url)),
          ],
          {
            cwd: fileURLToPath(new URL('../../../', import.meta.url)),
            env: {
              PATH: process.env.PATH,
              HOME: root,
              USER: process.env.USER,
              INTAKE_VM_PAIR: join(root, 'pair'),
              INTAKE_VM_PORT: String(await freePort()),
              INTAKE_AGENT_DATABASE_URL: fixture.runner.url,
              INTAKE_AGENT_SCHEDULER_DATABASE_URL: fixture.scheduler.url,
              INTAKE_AGENT_STATE_ROOT: stateRoot,
              INTAKE_ACTOR_ID: fixture.config.actorId,
              INTAKE_TARGET_ID: fixture.config.targetId,
              INTAKE_TARGET_CONTEXT_ID: fixture.config.targetContextId,
              INTAKE_PROCESSING_CHANNEL_SECRET: fixture.config.channelSecret,
              INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
              ...overrides,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        worker = spawned
        finished = new Promise((resolve) => {
          spawned.once('exit', (code) => resolve({ code }))
          spawned.once('error', (error) => resolve({ error }))
        })
        let output = ''
        spawned.stderr.on('data', (bytes: Buffer) => (output += bytes.toString()))
        const outcome = await Promise.race([
          finished,
          delay(WORKER_EXIT_TIMEOUT_MS).then(() => 'still running' as const),
        ])
        assert.notStrictEqual(
          outcome,
          'still running',
          'the worker did not refuse within its deadline',
        )
        assert.ok(typeof outcome === 'object' && 'code' in outcome, 'the worker did not start')
        assert.strictEqual(outcome.code, 1)
        assert.match(output, new RegExp(`"code":"${misconfiguration.code}"`))
        assert.strictEqual(before, 'running')
        assert.strictEqual(await stateOf(), before)
      },
    )
  }

  test('a retained session input decodes only with both web settings sealed', async (t) => {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const { attempt } = await leadSession(fixture, capture, {
      state: 'queued',
      profile: { id: 'shared-vm-agent/4', agent: SELECTION, settingsRevision: '1' },
    })
    const {
      rows: [retained],
    } = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
      `SELECT i.manifest_bytes, i.manifest_digest
       FROM processing_attempt a JOIN processing_input i ON i.id = a.input_id
      WHERE a.id = $1`,
      [attempt],
    )
    const manifest = decodeSessionInput(retained.manifest_bytes, retained.manifest_digest)
    assert.deepEqual(manifest.web, { public_pages: false, prefer_datasheets: false })
    const web = { public_pages: true, prefer_datasheets: false }
    const withWeb = sealed({ ...manifest, web })
    assert.deepEqual(decodeSessionInput(withWeb.bytes, withWeb.digest).web, web)
    for (const malformed of [
      undefined,
      { public_pages: 'yes', prefer_datasheets: false },
      { public_pages: true },
      { public_pages: true, prefer_datasheets: false, extra: 'x' },
    ]) {
      const input = sealed({ ...manifest, web: malformed })
      assert.throws(
        () => decodeSessionInput(input.bytes, input.digest),
        undefined,
        undefined,
        JSON.stringify(malformed),
      )
    }
  })
})
