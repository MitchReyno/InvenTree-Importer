import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { once } from 'node:events'
import { readFile, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import WebSocket from 'ws'
import {
  HISTORY_HEADER,
  LIVE_PROTOCOL,
  type LiveFrameDto,
  type ManualRunDto,
} from '@invimport/contracts'
import { until } from '@invimport/test-kit/io'
import { clientLevel } from '#test/support/client-level.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { ownedPgTools } from '#test/support/pg-tools.ts'
import { backupArchive, restoreArchive } from '#/operations/archive.service.ts'
import { startApply } from '#/execution/supervisor.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'

useSystemClock()

describe('operations-recovery', () => {
  async function setActivation(gateRoot: string, enabled: boolean) {
    const path = join(gateRoot, 'activation.json')
    const value = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...value, enabled }), { mode: 0o600 })
  }

  test(
    'real DBOS/manual run publishes live completion; older coherent restore cannot repeat its later remote create',
    { timeout: 90000 },
    async () => {
      const fixture = await manualProcess()
      const restored = await isolatedDatabase({ migrate: false, restore: true })
      const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-restore-history-')))
      let socket: WebSocket | undefined
      try {
        await fixture.startWeb()
        const capture = await fixture.seedCapture()
        await fixture.startRunner()
        const selected = {
          expected_batch_revision: capture.batch.revision,
          selected_lot_ids: [capture.a.id],
        }
        assert.strictEqual(
          (await fixture.http(`/batches/${capture.batch.id}/reviews`, selected)).status,
          200,
        )
        const prepared = await fixture.http(`/batches/${capture.batch.id}/preparations`, selected)
        const preview = prepared.value.preparation
        const accepted = await fixture.http(`/preparations/${preview.id}/approvals`, {
          preparation_id: preview.id,
          expected_plan_sha256: preview.plan_sha256,
          expected_review_fingerprint: preview.review_fingerprint,
          selected_lot_ids: preview.selected_lot_ids,
          expected_target_revision: preview.target_revision,
        })
        assert.strictEqual(accepted.status, 200)
        const runId = accepted.value.run_id as string
        await fixture.stopRunner()
        await setActivation(fixture.gateRoot, false)
        const config = {
          databaseUrl: fixture.db.url,
          schedulerDatabaseUrl: fixture.scheduler.url,
          gateRoot: fixture.gateRoot,
          archive: join(root, 'archive'),
        }
        await backupArchive(fixture.db.pool, config, ownedPgTools)
        const frames: LiveFrameDto[] = []
        socket = new WebSocket(fixture.config.origin.replace('http:', 'ws:') + '/api/v1/live', {
          headers: { origin: fixture.config.origin },
        })
        socket.on('message', (bytes) => frames.push(JSON.parse(bytes.toString())))
        await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
        const bootstrap = await fixture.http('/bootstrap')
        socket.send(
          JSON.stringify({
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: bootstrap.value.csrf_token,
            cursors: [],
          }),
        )
        await until(
          'live ready frame',
          async () => frames,
          (value) => value.some((frame) => frame.type === 'ready'),
        )
        await setActivation(fixture.gateRoot, true)
        await fixture.startRunner()
        const original = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        assert.strictEqual(
          (await fixture.http(`/runs/${runId}/start`, { expected_run_revision: original.revision }))
            .status,
          200,
        )
        const completed = await until(
          'run settled complete',
          async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto,
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        await until(
          'changed frame for the completed run',
          async () => frames,
          (value) =>
            value.some(
              // Changes close together share a frame, which names the latest.
              (frame) =>
                frame.type === 'changed' &&
                BigInt(frame.sequence) >= BigInt(completed.cursor.sequence),
            ),
        )
        assert.strictEqual(completed.confirmed_stock_ids.length, 1)
        await fixture.stopRunner()
        await fixture.stopWeb()
        await setActivation(fixture.gateRoot, false)
        const result = await restoreArchive(
          restored.pool,
          {
            ...config,
            databaseUrl: restored.url,
            schedulerDatabaseUrl: restored.url,
            blobRoot: join(root, 'restored-blobs'),
          },
          ownedPgTools,
        )
        assert.strictEqual(result.status, 'restored-quarantined')
        assert.strictEqual(
          (
            await restored.pool.query(
              "SELECT count(*) FROM information_schema.tables WHERE table_schema='dbos'",
            )
          ).rows[0].count === '0',
          false,
        )
        await expect(
          startApply({
            databaseUrl: restored.url,
            gateRoot: fixture.gateRoot,
            runId,
            profile: fixture.runnerConfig.profile,
          }),
        ).rejects.toThrow(/apply_disabled/)
        // Even an explicit fixture-only reactivation cannot erase independent post-backup witnesses.
        await setActivation(fixture.gateRoot, true)
        const authority = await loadRun(restored.pool, runId)
        await expect(
          new ExternalGate(fixture.gateRoot).check(restored.pool, authority.plan),
        ).rejects.toThrow(/restore_history_missing/)
        const attempted = await startApply({
          databaseUrl: restored.url,
          gateRoot: fixture.gateRoot,
          runId,
          profile: fixture.runnerConfig.profile,
        })
        await expect(attempted.completed).rejects.toThrow(/apply_interrupted_inspect_original_run/)
        assert.strictEqual(
          (await fixture.fake.records()).filter(
            (row) => row.method === 'POST' && row.path === '/api/stock/',
          ).length,
          1,
        )
        await setActivation(fixture.gateRoot, false)
      } finally {
        socket?.terminate()
        await restored.dispose()
        await fixture.dispose()
      }
    },
  )

  test(
    'actual web drains an open socket and quarantines incompatible migrations without leaking configuration',
    { timeout: 30000 },
    async () => {
      const fixture = await manualProcess()
      let socket: WebSocket | undefined
      try {
        await fixture.startWeb()
        socket = new WebSocket(fixture.config.origin.replace('http:', 'ws:') + '/api/v1/live', {
          headers: { origin: fixture.config.origin },
        })
        await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) })
        await fixture.stopWeb()
        await closed
        assert.strictEqual(fixture.webChild?.exitCode, 0)
        await fixture.db.pool.query(
          'UPDATE schema_migration SET sha256=$1 WHERE name=(SELECT min(name) FROM schema_migration)',
          ['0'.repeat(64)],
        )
        await expect(fixture.startWeb()).rejects.toThrow(/manual_web_failed/)
        const errors = fixture.webDiagnostic
        assert.ok(errors.includes('web_startup_refused'))
        assert.strictEqual(errors.includes(fixture.config.apiKey), false)
        // TODO(#741): the web child gets fixture.api.url; check that URL and its password.
        assert.strictEqual(errors.includes(fixture.db.url), false)
        assert.strictEqual(
          (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
          0,
        )
      } finally {
        socket?.terminate()
        await fixture.dispose()
      }
    },
  )

  test(
    'the web process logs a saved token, a target read failure and a 500 without echoing a secret',
    { timeout: 60000 },
    async () => {
      const fixture = await manualProcess()
      const parent = await realpath(await mkdtemp(join(tmpdir(), 'intake-ops-secrets-')))
      // Another token InvenTree accepts, since a refused one is never saved.
      const token = FAKE_WRITER_TOKEN
      try {
        await fixture.startWeb({ INTAKE_SECRETS_DIR: join(parent, 'secrets') })
        const bootstrap = await fetch(`${fixture.config.origin}/api/v1/bootstrap`)
        const csrf = ((await bootstrap.json()) as { csrf_token: string }).csrf_token
        const saved = await fetch(`${fixture.config.origin}/api/v1/inventory-credential`, {
          method: 'PUT',
          headers: {
            origin: fixture.config.origin,
            ...clientLevel,
            [HISTORY_HEADER]: bootstrap.headers.get(HISTORY_HEADER)!,
            'x-intake-csrf': csrf,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ token }),
        })
        assert.strictEqual(saved.status, 200, await saved.text())
        // Restarted, so the token in use is the one loaded from the secrets directory.
        await fixture.stopWeb()
        await fixture.startWeb({ INTAKE_SECRETS_DIR: join(parent, 'secrets') })

        // A forced 500: the next edit's revision is already taken.
        const created = await fixture.http('/batches', { title: 'Logged failures', note: 'ops' })
        const batch = created.value as { id: string; revision: string }
        const bytes = Buffer.from('{}')
        await fixture.db.pool.query(
          `INSERT INTO public.capture_revision (batch_id, revision, actor_id, command_bytes, command_digest)
         SELECT id, $2, actor_id, $3, $4 FROM public.capture_batch WHERE id=$1`,
          [
            batch.id,
            (BigInt(batch.revision) + 1n).toString(),
            bytes,
            createHash('sha256').update(bytes).digest(),
          ],
        )
        const failed = await fixture.http(`/batches/${batch.id}/edits`, {
          expected_revision: batch.revision,
          change: { kind: 'add_part', label: 'Collides' },
        })
        assert.strictEqual(failed.status, 500)

        // A target read that fails in transport: InvenTree has gone away.
        await fixture.fake.close()
        const observed = await fixture.http(`/batches/${batch.id}/observations`, {
          model: 'part',
          pk: '29',
        })
        assert.strictEqual(observed.status, 503)
        await fixture.stopWeb()

        const stderr = fixture.webStderr
        const events = stderr
          .split('\n')
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as { event: string }).event)
        assert.ok(events.includes('request_failed'), stderr)
        assert.ok(events.includes('inventory_read_failed'), stderr)
        const password = new URL(fixture.api.url).password
        for (const secret of [token, FAKE_READER_TOKEN, fixture.api.url, password]) {
          assert.strictEqual(stderr.includes(secret), false, 'a secret reached stderr')
          assert.strictEqual(stderr.includes(JSON.stringify(secret).slice(1, -1)), false)
        }
      } finally {
        await fixture.dispose()
        await rm(parent, { recursive: true, force: true })
      }
    },
  )
})
