import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_MODEL_BEFORE_SAVE } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { laneGuest } from '#test/support/vm-lanes.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { formedBatch, photoWithNote } from '#test/support/lot-pipeline.ts'
import { freePort } from '@invimport/test-kit/io'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { startMcpProxy } from '#/agents/shared-vm/mcp-proxy.ts'
import type { nativeTurn } from './shared-vm/turns/native-turn.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { executeSessionCommand } from '#/agents/session/session-execution.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn } from './shared-vm/turns/guest-turn.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('stage-profile-vm', () => {
  const protectedHosts = ['127.0.0.1', 'inventory.example.com']

  /** A `/4` Examine lead sealed by normal queueing under the stage input switch. */
  async function stageLead(
    t: TestHooks,
    web: boolean,
    store?: (fixture: Fixture) => Promise<BlobStore>,
  ) {
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
    testCleanup(t).after(() => fixture.dispose())
    fixture.config.syntheticRoute = 'local'
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: {
          provider: 'claude',
          authentication: 'subscription',
          model: DEFAULT_MODEL_BEFORE_SAVE.claude,
        },
        web: { public_pages: web, prefer_datasheets: web },
      }),
    )
    const capture = await fixture.seedCapture()
    const blobs = store ? await store(fixture) : undefined
    const photo = await photoWithNote(fixture, capture.batch.id, 'Tray', 'LED 0603 red ×500', blobs)
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const {
      rows: [lead],
    } = await fixture.db.pool.query<{
      attempt: string
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT a.id AS attempt, i.manifest_bytes, i.manifest_digest FROM processing_job j
       JOIN processing_attempt a ON a.id=j.current_attempt_id
       JOIN processing_input i ON i.id=a.input_id
      WHERE j.batch_id=$1 AND j.stage='examine'`,
      [capture.batch.id],
    )
    return {
      fixture,
      attempt: lead.attempt,
      manifest: decodeSessionInput(lead.manifest_bytes, lead.manifest_digest),
      photo,
      store: blobs,
    }
  }

  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  interface PairedOptions {
    web: boolean
    /** Gives the photo real bytes and runs a real tool server behind a forwarder. */
    tools?: boolean
    /** Rewrites the tool server's reply to the coordinator's `n`th request (from 1). */
    tamper?: (n: number, body: string) => string | Promise<string>
    /** Delays the release commit the coordinator starts on an acknowledgement. */
    releaseDelayMs?: number
    /** Makes the release commit the coordinator starts reject, as a lost database would. */
    releaseFails?: boolean
    releaseHoldMs?: number
    runNative?: (
      lead: { evidence: string; version: string },
      request: Parameters<typeof nativeTurn>[2],
    ) => Promise<void>
  }

  /** Runs the lead's turn through a real coordinator and the real isolated guest handler. */
  async function pairedStageTurn(t: TestHooks, options: PairedOptions) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-stage-vm-')))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    const sessionsRoot = join(root, 'guest-sessions')
    await mkdir(join(root, 'reap'))
    await mkdir(join(root, 'policy'))
    const { fixture, attempt, manifest, photo, store } = await stageLead(
      t,
      options.web,
      options.tools
        ? async (fixture) =>
            BlobStore.initialize(join(root, 'blobs'), await readMediaStoreIdentity(fixture.db.pool))
        : undefined,
    )
    // Each request the coordinator forwards, with the releases committed when it arrived.
    const forwarded: { method: string; tool?: string; releases: number }[] = []
    let toolUrl = 'http://127.0.0.1:1'
    if (options.tools) {
      const server = await startSessionToolServer({
        pool: fixture.runner.pool,
        config: fixture.config,
        store,
        evidenceImage: 'original',
        statusIntervalMs: 0,
      })
      testCleanup(t).after(() => server.close())
      const forwarder = createServer(async (req: IncomingMessage, res) => {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const body = Buffer.concat(chunks).toString()
        const parsed = JSON.parse(body) as { method: string; params?: { name?: string } }
        forwarded.push({
          method: parsed.method,
          tool: parsed.params?.name,
          releases: await releases(fixture, attempt),
        })
        const n = forwarded.length
        const reply = await fetch(server.url, {
          method: 'POST',
          headers: req.headers as Record<string, string>,
          body,
        })
        const text = await reply.text()
        const headers: Record<string, string> = {}
        reply.headers.forEach((value, key) => {
          if (key !== 'content-length' && key !== 'transfer-encoding') headers[key] = value
        })
        res
          .writeHead(reply.status, headers)
          .end(options.tamper ? await options.tamper(n, text) : text)
      })
      forwarder.listen(0, '127.0.0.1')
      await once(forwarder, 'listening')
      testCleanup(t).after(() => forwarder.close())
      toolUrl = 'http://127.0.0.1:' + (forwarder.address() as AddressInfo).port + '/mcp'
    }
    const port = await freePort()
    const log = captureLogs(t)
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts,
      ...(options.releaseHoldMs !== undefined ? { releaseHoldMs: options.releaseHoldMs } : {}),
    })
    testCleanup(t).after(() => bridge.close())
    const commits: Promise<void>[] = []
    const session = runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
        toolUrl,
        drivers: {
          'shared-vm-agent/4': (turn, context: SessionDriverContext) =>
            bridge.driver(turn, {
              ...context,
              releaseView: async (viewSeq) => {
                const commit = (async () => {
                  await delay(options.releaseDelayMs ?? 0)
                  if (options.releaseFails) {
                    throw new Error('release_write_lost')
                  }
                  await context.releaseView!(viewSeq)
                })()
                commits.push(commit)
                await commit
              },
            }),
        },
      },
      attempt,
      AbortSignal.timeout(30000),
    )
    // The guest its lane started for this turn.
    const { socket, binding: lane } = await laneGuest(t, { port, root }, 'claude', 'tools')
    testCleanup(t).after(() => socket.destroy())
    const policyPath = join(root, 'policy', 'policy.json')
    const seen: { policy: unknown; instructions: string; tools: readonly string[] }[] = []
    await serveGuestTurn(socket, {
      lane,
      provider: 'claude',
      isolated: true,
      reapProof: true,
      sessionsRoot,
      reapPath: join(root, 'reap', 'turn'),
      policyPath,
      runNative: async (_context, opening, request) => {
        seen.push({
          policy: JSON.parse(await readFile(policyPath, 'utf8')),
          instructions: opening.instructions,
          tools: opening.tools,
        })
        await options.runNative?.({ evidence: photo.evidence, version: photo.version }, request)
      },
    })
    const result = await session
    const [lineage] = await readdir(sessionsRoot)
    const [journal] = await readdir(join(sessionsRoot, lineage))
    const recorded = await readFile(join(sessionsRoot, lineage, journal), 'utf8')
    const failures = await fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1",
      [attempt],
    )
    return {
      manifest,
      seen,
      result,
      outcome: recorded.split('\n')[1],
      failures: failures.rows,
      forwarded,
      log,
      attempt,
      views: () => count(fixture, attempt, 'photo_view'),
      /** Waits for every release commit started, then counts the attempt's releases. */
      settledReleases: async () => {
        await Promise.allSettled(commits)
        return releases(fixture, attempt)
      },
    }
  }

  async function count(fixture: Fixture, attempt: string, kind: 'photo_view' | 'photo_release') {
    const { rows } = await fixture.db.pool.query<{ count: string }>(
      'SELECT count(*) FROM agent_session_outbox WHERE session_id=$1 AND kind=$2',
      [attempt, kind],
    )
    return Number(rows[0].count)
  }

  const releases = (fixture: Fixture, attempt: string) => count(fixture, attempt, 'photo_release')

  /** A provider in the guest: calls tools through the real guest MCP proxy. */
  async function provider(
    request: Parameters<typeof nativeTurn>[2],
    script: (
      call: (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>,
    ) => Promise<void>,
  ) {
    const proxy = await startMcpProxy(request, true, 'file')
    let id = 0
    const call = async (name: string, args: unknown, signal?: AbortSignal) => {
      const response = await fetch(proxy.toolUrl, {
        method: 'POST',
        signal,
        headers: { authorization: 'Bearer ' + proxy.capability },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++id,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      if (response.status !== 200) {
        throw new Error('proxy_status_' + response.status)
      }
      return ((await response.json()) as { result: unknown }).result
    }
    try {
      await script(call)
    } finally {
      await proxy.flush()
      await proxy.close()
    }
  }

  for (const web of [true, false]) {
    test(
      `a /4 lead runs on the paired VM with its sealed web setting ${web ? 'on' : 'off'}`,
      { timeout: 60000 },
      async (t) => {
        const { manifest, seen, outcome, failures } = await pairedStageTurn(t, { web })
        assert.strictEqual(manifest.schema_version, 'bench-intake-input/7')
        assert.strictEqual(manifest.profile_id, 'shared-vm-agent/4')
        assert.deepEqual(manifest.web, { public_pages: web, prefer_datasheets: web })
        assert.deepEqual(failures, [])
        assert.strictEqual(outcome, 'done')
        assert.strictEqual(seen.length, 1)
        assert.deepEqual(seen[0].policy, {
          version: 2,
          route: 'claude',
          public_pages: web,
          protected_hosts: protectedHosts,
        })
        // The stage pack reaches the provider, and with it the stage tools.
        assert.ok(seen[0].tools.includes('read_guide'), seen[0].tools.join(','))
        assert.ok(seen[0].instructions.length > 0)
      },
    )
  }

  test(
    'a /4 fetch is released before the next tool request reaches the tool server',
    { timeout: 60000 },
    async (t) => {
      const turn = await pairedStageTurn(t, {
        web: false,
        tools: true,
        // Slower than the turn's next request, faster than the bound.
        releaseDelayMs: 400,
        releaseHoldMs: 5000,
        runNative: (photo, request) =>
          provider(request, async (call) => {
            const fetched = (await call('fetch_evidence', {
              evidence_id: photo.evidence,
              version_id: photo.version,
            })) as { structuredContent: { ok: boolean; view_seq?: string } }
            assert.strictEqual(fetched.structuredContent.ok, true, JSON.stringify(fetched))
            assert.ok(fetched.structuredContent.view_seq)
            await call('read_guide', {})
          }),
      })
      assert.deepEqual(turn.failures, [])
      assert.strictEqual(turn.outcome, 'done')
      const next = turn.forwarded.find((request) => request.tool === 'read_guide')
      assert.strictEqual(next?.releases, 1, JSON.stringify(turn.forwarded))
    },
  )

  test(
    'a release commit slower than the bound lets the next request through, and still records',
    { timeout: 60000 },
    async (t) => {
      const turn = await pairedStageTurn(t, {
        web: false,
        tools: true,
        releaseDelayMs: 1500,
        releaseHoldMs: 200,
        runNative: (photo, request) =>
          provider(request, async (call) => {
            await call('fetch_evidence', { evidence_id: photo.evidence, version_id: photo.version })
            await call('read_guide', {})
          }),
      })
      assert.strictEqual(turn.outcome, 'done')
      const next = turn.forwarded.find((request) => request.tool === 'read_guide')
      // Not yet released when it passed, so a citation then would have been refused.
      assert.strictEqual(next?.releases, 0, JSON.stringify(turn.forwarded))
      assert.strictEqual(await turn.settledReleases(), 1)
    },
  )

  test(
    'a release commit that fails is logged with its cause, and the turn goes on',
    { timeout: 60000 },
    async (t) => {
      const turn = await pairedStageTurn(t, {
        web: false,
        tools: true,
        releaseFails: true,
        runNative: (photo, request) =>
          provider(request, async (call) => {
            await call('fetch_evidence', { evidence_id: photo.evidence, version_id: photo.version })
            await call('read_guide', {})
          }),
      })
      assert.strictEqual(turn.outcome, 'done')
      assert.strictEqual(await turn.settledReleases(), 0)
      const failed = turn.log.records.filter((record) => record.event === 'vm_view_release_failed')
      assert.strictEqual(failed.length, 1, JSON.stringify(turn.log.records))
      assert.strictEqual(failed[0].level, 'warn')
      assert.strictEqual(failed[0].attempt_id, turn.attempt)
      assert.match(JSON.stringify(failed[0].error), /release_write_lost/)
    },
  )

  test(
    'a fetch whose guest staging fails after the view commits is never released',
    { timeout: 60000 },
    async (t) => {
      const turn = await pairedStageTurn(t, {
        web: false,
        tools: true,
        tamper: (_n, body) => {
          const reply = JSON.parse(body)
          if (reply.result?.structuredContent?.delivered) {
            reply.result.structuredContent.delivered.sha256 = '0'.repeat(64)
          }
          return JSON.stringify(reply)
        },
        runNative: (photo, request) =>
          provider(request, async (call) => {
            await expect(
              call('fetch_evidence', { evidence_id: photo.evidence, version_id: photo.version }),
            ).rejects.toThrow(/proxy_status_502/)
            // The turn goes on, and its next request isn't held for a release that never comes.
            await call('read_guide', {})
          }),
      })
      assert.strictEqual(turn.outcome, 'done')
      assert.ok(turn.forwarded.some((request) => request.tool === 'read_guide'))
      assert.strictEqual(await turn.views(), 1)
      assert.strictEqual(await turn.settledReleases(), 0)
    },
  )

  test(
    'a fetch whose response write fails sends no acknowledgement and is never released',
    { timeout: 60000 },
    async (t) => {
      const gaveUp = new AbortController()
      const turn = await pairedStageTurn(t, {
        web: false,
        tools: true,
        // The provider gives up once the view has committed, before its reply is written.
        tamper: async (n, body) => {
          if (n === 1) {
            gaveUp.abort()
            await delay(300)
          }
          return body
        },
        runNative: (photo, request) =>
          provider(request, async (call) => {
            await expect(
              call(
                'fetch_evidence',
                { evidence_id: photo.evidence, version_id: photo.version },
                gaveUp.signal,
              ),
            ).rejects.toThrow()
            await call('read_guide', {})
          }),
      })
      assert.strictEqual(turn.outcome, 'done')
      assert.strictEqual(turn.forwarded[0]?.tool, 'fetch_evidence', JSON.stringify(turn.forwarded))
      assert.strictEqual(await turn.views(), 1)
      assert.strictEqual(await turn.settledReleases(), 0)
    },
  )

  /**
   * A cleared `/4` Research lot's turn through the paired VM. With `hold`, Match starts holding the
   * lot after the runner's own pre-send check, while the coordinator waits for a peer.
   */
  /** A batch formed under `/4` by normal queueing, its successors sealing a VM subscription. */
  function vmStageBatch(t: TestHooks) {
    return formedBatch(t, {
      stageInputs: true,
      profileId: 'shared-vm-agent/4',
      beforeMatch: async (fixture) => {
        const settings = await fixture.http('/agent-settings')
        await saveAgentSettings(
          fixture.api.pool,
          fixture.config,
          singleProvider({
            expected_revision: (settings.value as { revision: string }).revision,
            selection: {
              provider: 'claude',
              authentication: 'subscription',
              model: DEFAULT_MODEL_BEFORE_SAVE.claude,
            },
            lots_per_session: { research: 1, images: 1 },
            session_concurrency: 8,
          }),
        )
      },
    })
  }

  test('the scheduler runs a normally queued /4 command', { timeout: 120000 }, async (t) => {
    const batch = await vmStageBatch(t)
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    const {
      rows: [command],
    } = await batch.fixture.db.pool.query<{ workflow_id: string; payload_bytes: Buffer }>(
      `SELECT c.workflow_id, c.payload_bytes FROM command c
     JOIN processing_attempt a ON a.command_id=c.id WHERE a.id=$1`,
      [research.attempt_id],
    )
    let ran = 0
    const deps = { ...batch.deps, drivers: { 'shared-vm-agent/4': async () => void ran++ } }
    await executeSessionCommand(
      deps,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
      AbortSignal.timeout(30000),
    )
    assert.strictEqual(ran, 1)
  })

  async function researchTurnOnVm(t: TestHooks, hold: boolean | 'locked') {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-stage-hold-')))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)
    await mkdir(join(root, 'reap'))
    await mkdir(join(root, 'policy'))
    const batch = await vmStageBatch(t)
    const { fixture } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      protectedHosts,
    })
    testCleanup(t).after(() => bridge.close())
    let waiting!: () => void
    const peerWait = new Promise<void>((resolve) => (waiting = resolve))
    const session = runSessionTurn(
      {
        ...batch.deps,
        drivers: {
          'shared-vm-agent/4': (turn, context) => {
            waiting()
            return bridge.driver(turn, context)
          },
        },
      },
      research.attempt_id,
      AbortSignal.timeout(30000),
    )
    await peerWait
    await delay(200)
    if (hold === true) {
      await fixture.db.pool.query(
        'UPDATE processing_match SET identity_revision = identity_revision + 1 WHERE lot_id=$1',
        [lot.id],
      )
    }
    // A Match writer (such as a Capture edit correcting identities) holding the lot's row across
    // the send, in whatever order it locks its lots.
    let writer: {
      query: (text: string, values?: unknown[]) => Promise<unknown>
      release: () => void
    }
    if (hold === 'locked') {
      writer = await fixture.db.pool.connect()
      await writer.query('BEGIN')
      await writer.query('SELECT 1 FROM processing_match WHERE lot_id=$1 FOR UPDATE', [lot.id])
      // Released well after the gate would have sent had it waited for the lock.
      setTimeout(() => {
        void writer.query('COMMIT').finally(() => writer.release())
      }, 3000)
    }
    // The guest its lane started for this turn.
    const { socket, binding: lane } = await laneGuest(t, { port, root }, 'claude', 'tools')
    testCleanup(t).after(() => socket.destroy())
    let sent = 0
    const guest = serveGuestTurn(socket, {
      lane,
      provider: 'claude',
      isolated: true,
      reapProof: true,
      sessionsRoot: join(root, 'guest-sessions'),
      reapPath: join(root, 'reap', 'turn'),
      policyPath: join(root, 'policy', 'policy.json'),
      runNative: async () => {
        sent++
      },
    }).catch(() => undefined)
    const settled = await session
    await guest
    const {
      rows: [row],
    } = await fixture.db.pool.query<{ session_state: string; turn_count: string }>(
      'SELECT session_state, turn_count FROM agent_session WHERE attempt_id=$1',
      [research.attempt_id],
    )
    return { settled, sent, row }
  }

  test(
    'a Match hold that lands while the coordinator waits for a peer puts the turn back unsent',
    { timeout: 120000 },
    async (t) => {
      const held = await researchTurnOnVm(t, true)
      assert.strictEqual(held.sent, 0)
      assert.strictEqual(held.settled, 'queued')
      assert.deepEqual(held.row, { session_state: 'queued', turn_count: '0' })

      // A Match writer holding the lot's row: the gate never waits on it, so it can't deadlock with
      // a writer that locks lots in another order; the turn goes back unsent.
      const locked = await researchTurnOnVm(t, 'locked')
      assert.strictEqual(locked.sent, 0)
      assert.strictEqual(locked.settled, 'queued')
      assert.deepEqual(locked.row, { session_state: 'queued', turn_count: '0' })

      // The control: without the hold the same turn reaches the provider.
      const control = await researchTurnOnVm(t, false)
      assert.strictEqual(control.sent, 1)
      assert.strictEqual(control.settled, 'finished')
    },
  )
})
