import { useSystemClock } from '#test/support/clocks.ts'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, test, describe } from 'vitest'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { serverIdentity } from '#/dev/pg-identity.ts'
import { readDevState, type FakeDevState } from '#/dev/state.ts'
import { STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { lotSession } from '#test/support/sessions.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('stage-cutover', () => {
  test(
    'launcher setup keeps stock effects on a reap launch and publishes both configurations on a normal one',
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
      const setup = (profile: string, launch = '1') =>
        ownedTask(own, (signal) =>
          promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/dev/setup.ts'], {
            cwd: fileURLToPath(new URL('../../', import.meta.url)),
            env: {
              ...env,
              INTAKE_PROCESSING_PROFILE: profile,
              INTAKE_DEV_STAGE_CUTOVER: launch,
            },
            signal,
          }),
        )
      await expect(setup('shared-vm-agent/4', '')).rejects.toThrow(
        /development_cutover_restart_required/,
      )
      assert.strictEqual(await readFile(app, 'utf8'), original)
      const activation = join(fixture.gateRoot, 'activation.json')
      const oldActivation = await readFile(activation, 'utf8')
      // The recovery-only launch must reach the worker that can release held capacity.
      await setup('shared-vm-agent/4', 'reap')
      assert.strictEqual(await readFile(app, 'utf8'), original)
      assert.strictEqual(await readFile(activation, 'utf8'), oldActivation)
      await setup('shared-vm-agent/4')
      const capacity = await fixture.db.pool.query<{ rolname: string; rolconnlimit: number }>(
        'SELECT rolname,rolconnlimit FROM pg_roles WHERE rolname=ANY($1)',
        [[fixture.scheduler.name, fixture.runner.name, fixture.apply.name]],
      )
      assert.deepEqual(Object.fromEntries(capacity.rows.map((r) => [r.rolname, r.rolconnlimit])), {
        [fixture.scheduler.name]: 20,
        [fixture.runner.name]: 8,
        [fixture.apply.name]: 8,
      })
      const switched = await readDevState(root)
      assert.strictEqual(switched.version, 1)
      if (switched.version === 1) {
        assert.strictEqual(
          switched.runnerConfig.profile.effectsCapability,
          STAGE_EFFECTS_CAPABILITY,
        )
        assert.ok(switched.verifyRunnerConfigPath)
      }
      // Ordinary local restart must let the worker recover a slot left by its last run.
      const localCapture = await fixture.seedCapture()
      const local = await lotSession(
        fixture,
        { batch: localCapture.batch, packetA: localCapture.a },
        localCapture.a,
      )
      await fixture.db.pool.query(
        'INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at) VALUES($1,0,$2,now())',
        [fixture.identity.actor, local.attempt],
      )
      const activeState = await readFile(app, 'utf8')
      await setup('synthetic-session/1')
      assert.strictEqual(await readFile(app, 'utf8'), activeState)
      const held = await fixture.db.pool.query(
        'SELECT attempt_id FROM agent_slot WHERE actor_id=$1 AND slot_index=0',
        [fixture.identity.actor],
      )
      assert.strictEqual(held.rows[0].attempt_id, local.attempt)
    },
  )
})
