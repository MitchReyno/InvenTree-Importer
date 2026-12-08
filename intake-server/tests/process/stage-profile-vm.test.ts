import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { DEFAULT_MODEL_BEFORE_SAVE } from '@invimport/contracts'
import { processingFixture } from '../support/processing.ts'
import { freePort } from '../support/manual-process.ts'
import { pairedCertificates } from '../support/vm-pairing.ts'
import { singleProvider } from '../support/agent-settings.ts'
import { photoWithNote } from '../support/lot-pipeline.ts'
import { saveAgentSettings } from '#/agents/settings.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'

const protectedHosts = ['127.0.0.1', 'inventory.example.com']

/** A `/4` Examine lead sealed by normal queueing under the stage input switch. */
async function stageLead(t: TestContext, web: boolean) {
  const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
  t.after(() => fixture.dispose())
  fixture.config.stageInputs = 'local'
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
  await photoWithNote(fixture, capture.batch.id, 'Tray', 'LED 0603 red ×500')
  await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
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
  }
}

/** Runs the lead's turn through a real coordinator and the real isolated guest handler. */
async function pairedStageTurn(t: TestContext, web: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'bench-stage-vm-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const sessionsRoot = join(root, 'guest-sessions')
  await mkdir(join(root, 'reap'))
  await mkdir(join(root, 'policy'))
  const { fixture, attempt, manifest } = await stageLead(t, web)
  const port = await freePort()
  const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
    protectedHosts,
  })
  t.after(() => bridge.close())
  const session = runSessionTurn(
    {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
      toolUrl: 'http://127.0.0.1:1',
      drivers: { 'shared-vm-agent/4': bridge.driver },
    },
    attempt,
    AbortSignal.timeout(30000),
  )
  const socket = connect({
    ...(await pairing(join(root, 'bench-guest'))),
    port,
    host: '127.0.0.1',
    servername: 'bench-coordinator',
  })
  t.after(() => socket.destroy())
  await once(socket, 'secureConnect')
  const policyPath = join(root, 'policy', 'policy.json')
  const seen: { policy: unknown; instructions: string; tools: readonly string[] }[] = []
  await serveGuestTurn(socket, {
    provider: 'claude',
    isolated: true,
    reapProof: true,
    sessionsRoot,
    reapPath: join(root, 'reap', 'turn'),
    policyPath,
    runNative: async (_context, opening) => {
      seen.push({
        policy: JSON.parse(await readFile(policyPath, 'utf8')),
        instructions: opening.instructions,
        tools: opening.tools,
      })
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
  return { manifest, seen, result, outcome: recorded.split('\n')[1], failures: failures.rows }
}

for (const web of [true, false]) {
  test(
    `a /4 lead runs on the paired VM with its sealed web setting ${web ? 'on' : 'off'}`,
    { timeout: 60000 },
    async (t) => {
      const { manifest, seen, outcome, failures } = await pairedStageTurn(t, web)
      assert.equal(manifest.schema_version, 'bench-intake-input/7')
      assert.equal(manifest.profile_id, 'shared-vm-agent/4')
      assert.deepEqual(manifest.web, { public_pages: web, prefer_datasheets: web })
      assert.deepEqual(failures, [])
      assert.equal(outcome, 'done')
      assert.equal(seen.length, 1)
      assert.deepEqual(seen[0].policy, {
        version: 1,
        public_pages: web,
        protected_hosts: protectedHosts,
      })
      // The stage pack reaches the provider, and with it the stage tools.
      assert.ok(seen[0].tools.includes('read_guide'), seen[0].tools.join(','))
      assert.ok(seen[0].instructions.length > 0)
    },
  )
}
