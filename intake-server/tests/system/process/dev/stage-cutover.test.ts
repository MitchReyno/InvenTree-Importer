import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { serverIdentity } from '#/dev/pg-identity.ts'
import { readDevState, type FakeDevState } from '#/dev/state.ts'
import { STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { lotSession } from '../../../support/sessions.ts'
import { manualFixture } from '../../../support/manual.ts'

test(
  'launcher setup preserves stock effects during drain and publishes both configurations on switch',
  { timeout: 120000 },
  async (t) => {
    const own = ownedResources(t)
    const root = await realpath(await mkdtemp(join(tmpdir(), 'stage-launch-')))
    own(() => rm(root, { recursive: true, force: true }))
    const retained = join(root, 'retained')
    await mkdir(retained, { mode: 0o700 })
    const fixture = await manualFixture({ media: true, effects: true, retainedRoot: retained })
    own(() => fixture.dispose())
    // Setup may provision a namespace-specific writer. Its ownership comment identifies this fixture's role.
    own(async () => {
      const roles = await fixture.db.pool.query<{ rolname: string }>(
        "SELECT rolname FROM pg_roles WHERE shobj_description(oid,'pg_authid')=$1",
        [`bench-intake-agent-writer:${fixture.db.name}`],
      )
      for (const { rolname } of roles.rows) {
        assert.match(rolname, /^intake_agent_writer_[a-f0-9]{32}$/)
        await fixture.db.pool.query(`DROP OWNED BY ${rolname}`)
        await fixture.db.pool.query(`DROP ROLE ${rolname}`)
      }
    })
    const admin = new URL(fixture.db.url)
    admin.pathname = '/postgres'
    const env = {
      INTAKE_DEV_ADMIN_URL: admin.toString(),
      INTAKE_APP_STATE: root,
      INTAKE_TARGET_PROFILE: 'fake',
      INTAKE_SYNTHETIC_ROUTE: 'bridge',
      INTAKE_DEV_STAGE_CUTOVER: '1',
      PATH: process.env.PATH,
      HOME: root,
    }
    const state: FakeDevState = {
      version: 1,
      serverId: await serverIdentity(env),
      databaseName: fixture.db.name,
      identity: fixture.identity,
      apiUrl: fixture.api.url,
      processingUrl: fixture.api.url,
      mediaUrl: fixture.api.url,
      fakeUrl: fixture.api.url,
      runnerConfig: fixture.runnerConfig,
      runnerConfigPath: fixture.runnerConfigPath,
      blobRoot: join(retained, 'blobs'),
      channelSecret: randomBytes(32).toString('hex'),
    }
    const app = join(root, 'app.json')
    const original = JSON.stringify(state)
    await writeFile(app, original, { mode: 0o600 })
    const setup = (profile: string, drain: string, launch = '1') =>
      ownedTask(own, (signal) =>
        promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/dev/setup.ts'], {
          cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
          env: {
            ...env,
            INTAKE_PROCESSING_PROFILE: profile,
            INTAKE_VM_AGENT_DRAIN: drain,
            INTAKE_DEV_STAGE_CUTOVER: launch,
          },
          signal,
        }),
      )
    await assert.rejects(
      setup('shared-vm-agent/3', 'false', ''),
      /development_cutover_restart_required/,
    )
    assert.equal(await readFile(app, 'utf8'), original)
    await setup('shared-vm-agent/3', 'true')
    assert.equal(await readFile(app, 'utf8'), original)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(
      fixture,
      { batch: capture.batch, packetA: capture.a },
      capture.a,
      {
        state: 'queued',
        profile: {
          id: 'shared-vm-agent/3',
          settingsRevision: '1',
          agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        },
      },
    )
    const activation = join(fixture.gateRoot, 'activation.json')
    const oldActivation = await readFile(activation, 'utf8')
    // The recovery-only launch must reach the worker that can release held capacity.
    await setup('shared-vm-agent/4', 'false', 'reap')
    assert.equal(await readFile(app, 'utf8'), original)
    assert.equal(await readFile(activation, 'utf8'), oldActivation)
    await assert.rejects(setup('shared-vm-agent/4', 'false'), /vm_agent_drain_incomplete/)
    assert.equal(await readFile(app, 'utf8'), original)
    assert.equal(await readFile(activation, 'utf8'), oldActivation)
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='finished', turn_count=1 WHERE attempt_id=$1",
      [queued.attempt],
    )
    await setup('shared-vm-agent/4', 'false')
    const switched = await readDevState(root)
    assert.equal(switched.version, 1)
    if (switched.version === 1) {
      assert.equal(switched.runnerConfig.profile.effectsCapability, STAGE_EFFECTS_CAPABILITY)
      assert.ok(switched.verifyRunnerConfigPath)
    }
  },
)
