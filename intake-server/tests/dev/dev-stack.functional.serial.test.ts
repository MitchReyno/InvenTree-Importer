import { settingsSave } from '@invimport/contracts/testing'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, access, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import sharp from 'sharp'
import { HISTORY_HEADER, LIVE_PROTOCOL } from '@invimport/contracts'
import { freePort, until } from '@invimport/test-kit/io'
import { processingCheckpoint } from '#test/support/processing-process.ts'
import { database } from '#/db/database.ts'
import { provisionLegacyDevApi } from '#test/support/dev-legacy.ts'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('dev-stack', () => {
  const repository = fileURLToPath(new URL('../../../', import.meta.url))
  type Running = { supervisor: number; origin: string; children: { name: string; pid: number }[] }

  test(
    'one-command dev app preserves data, proxies HTTP/WS, processes media and reloads only code',
    { timeout: 180000 },
    async () => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      assert.match(process.env.INTAKE_MEDIA_DECODER_IMAGE ?? '', /^sha256:[a-f0-9]{64}$/)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-dev-stack-')))
      const port = await freePort()
      const origin = `http://127.0.0.1:${port}`
      const source = join(repository, 'intake-server/src/dev/listen.ts')
      const original = await readFile(source)
      let modified = false
      let child: ChildProcess | undefined
      let output = ''
      let token = ''
      let history = ''
      const running = async () =>
        JSON.parse(await readFile(join(root, 'running.json'), 'utf8')) as Running
      const pid = (state: Running, name: string) =>
        state.children.find((item) => item.name === name)!.pid
      async function start() {
        output = ''
        child = spawn(process.execPath, ['tooling/dev.cjs'], {
          cwd: repository,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            INTAKE_ENV_FILE: '',
            INTAKE_APP_STATE: root,
            INTAKE_DEV_PORT: String(port),
            INTAKE_DEV_ADMIN_URL: process.env.INTAKE_TEST_ADMIN_URL,
            INTAKE_MEDIA_DECODER_IMAGE: process.env.INTAKE_MEDIA_DECODER_IMAGE,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        for (const stream of [child.stdout!, child.stderr!]) {
          stream.on('data', (bytes) => {
            output = (output + bytes.toString()).slice(-65536)
          })
        }
        await processingCheckpoint(
          async () => {
            assert.strictEqual(child!.exitCode, null, output)
            return output
          },
          (text) => text.includes('Development app ready:'),
          45000,
        )
        const bootstrap = await request('/bootstrap')
        assert.strictEqual(bootstrap.status, 200)
        token = bootstrap.value.csrf_token
        history = bootstrap.value.history_id
      }
      async function request(path: string, body?: unknown) {
        const response = await fetch(`${origin}/api/v1${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            origin,
            'content-type': 'application/json',
            ...clientLevel,
            [HISTORY_HEADER]: history,
            'x-intake-csrf': token,
            'idempotency-key': randomUUID(),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        return { status: response.status, value: await response.json() }
      }
      async function stop() {
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          return
        }
        const exited = once(child, 'close', { signal: AbortSignal.timeout(45000) })
        child.kill('SIGTERM')
        const [code] = await exited
        assert.strictEqual(code, 0, output)
      }
      try {
        await start()
        assert.strictEqual((await fetch(origin)).status, 200)
        const connection = await until(
          'fresh inventory connection',
          () => request('/connection-status'),
          (result) => result.value.target?.freshness === 'fresh',
        )
        assert.strictEqual(connection.status, 200)
        assert.strictEqual(
          connection.value.target.state,
          'reachable',
          JSON.stringify(connection.value),
        )
        const created = await request('/batches', {
          title: 'Retained full-stack smoke',
          note: 'Controlled synthetic note.',
        })
        assert.strictEqual(created.status, 201)
        const batch = created.value
        const edited = await request(`/batches/${batch.id}/edits`, {
          expected_revision: batch.revision,
          change: { kind: 'add_part', label: 'Owned test subject' },
        })
        assert.strictEqual(edited.status, 200)
        const png = await sharp(Buffer.from([10, 20, 30, 200, 100, 50]), {
          raw: { width: 2, height: 1, channels: 3 },
        })
          .png()
          .toBuffer()
        const media = await request(`/batches/${batch.id}/media`)
        const upload = await fetch(`${origin}/api/v1/batches/${batch.id}/media/originals`, {
          method: 'POST',
          headers: {
            origin,
            ...clientLevel,
            [HISTORY_HEADER]: history,
            'x-intake-csrf': token,
            'idempotency-key': randomUUID(),
            'content-type': 'application/octet-stream',
            'x-intake-media-revision': media.value.revision,
            'x-intake-media-label': 'Controlled PNG',
          },
          body: new Uint8Array(png),
        })
        assert.strictEqual(upload.status, 200)
        await processingCheckpoint(
          async () => (await request(`/batches/${batch.id}/media`)).value,
          (value) =>
            value.evidence.some((entry: { versions: { state: string }[] }) =>
              entry.versions.some((version) => version.state === 'ready'),
            ),
          30000,
        )
        // The session worker starts Examine for the ready photo once the batch has been quiet.
        const examined = await processingCheckpoint(
          async () => (await request(`/batches/${batch.id}/processing`)).value,
          (value) =>
            value.jobs.some(
              (job: { stage: string; session_state: string }) =>
                job.stage === 'examine' && job.session_state === 'finished',
            ),
          90000,
        )
        assert.deepEqual(
          examined.jobs.map((job: { stage: string; state: string }) => [job.stage, job.state]),
          [['examine', 'ready']],
        )
        const formed = (await request(`/batches/${batch.id}`)).value.lots
        assert.deepEqual(
          formed.map((lot: { origin?: string; label: string }) => [lot.origin, lot.label]),
          [['agent', 'controlled png']],
        )
        assert.deepEqual(
          (await running()).children
            .map((item) => item.name)
            .filter((name) => ['agents', 'apply', 'processing'].includes(name))
            .sort(),
          ['agents', 'apply'],
        )
        const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/v1/live`, {
          headers: { origin },
          handshakeTimeout: 5000,
        })
        try {
          await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
          const frame = once(socket, 'message', { signal: AbortSignal.timeout(5000) })
          socket.send(
            JSON.stringify({
              type: 'subscribe',
              protocol: LIVE_PROTOCOL,
              csrf_token: token,
              cursors: [],
            }),
          )
          assert.strictEqual(JSON.parse((await frame)[0].toString()).type, 'ready')
        } finally {
          socket.terminate()
        }
        let current = (await request(`/batches/${batch.id}`)).value
        async function edit(change: unknown) {
          const result = await request(`/batches/${batch.id}/edits`, {
            expected_revision: current.revision,
            change,
          })
          assert.strictEqual(result.status, 200, JSON.stringify(result.value))
          current = result.value
        }
        async function observe(model: string, pk: string) {
          const result = await request(`/batches/${batch.id}/observations`, { model, pk })
          assert.strictEqual(result.status, 201)
          return {
            mode: 'set',
            value: {
              observation_id: result.value.id,
              target_context_id: result.value.target_context_id,
              model,
              pk: result.value.pk,
            },
          }
        }
        await edit({ kind: 'part', id: current.parts[0].id, choice: await observe('part', '29') })
        await edit(
          settingsSave(current, { default_location: await observe('location', '43') } as never),
        )
        await edit({
          kind: 'add_lot',
          label: 'Controlled counted packet',
          note: '17 counted pieces.',
          part_subject_id: current.parts[0].id,
        })
        const lot = current.lots.find(
          (entry: { label: string }) => entry.label === 'Controlled counted packet',
        )
        await edit({ kind: 'lot', id: lot.id, quantity: { mode: 'set', value: '17' } })
        // The operator links the photo to the lot and confirms a Part photo and a stock photo of it.
        const { evidence } = (await request(`/batches/${batch.id}/media`)).value
        const photo = evidence[0].versions[0]
        async function changeMedia(change: unknown) {
          // A session may move the revision between the read and the command.
          await processingCheckpoint(
            async () => {
              const { revision } = (await request(`/batches/${batch.id}/media`)).value
              const command = { expected_revision: revision, change }
              return request(`/batches/${batch.id}/media/commands`, command)
            },
            (result) => {
              if (result.value.code === 'revision_conflict') return false
              assert.strictEqual(result.status, 200, JSON.stringify(result.value))
              return true
            },
          )
        }
        /** One of the photo's two pixels. */
        const crop = (x: number) => ({
          version: 'bench-intake-view/2',
          source_version_id: photo.id,
          source_digest: photo.digest,
          page: 1,
          page_width: 2,
          page_height: 1,
          view: {
            region: { x, y: 0, width: 1, height: 1 },
            quarter_turns: 0,
            straighten_millidegrees: 0,
          },
          light: {
            white_balance: false,
            contrast_clip_permille: null,
            gamma_thousandths: null,
            sharpen: false,
          },
        })
        const link = { kind: 'link', evidence_id: evidence[0].id, subject_id: lot.id, linked: true }
        await changeMedia(link)
        await changeMedia({
          kind: 'select_images',
          subject_id: lot.id,
          part_image: crop(0),
          stock_images: [crop(1)],
        })
        // Until the crops are decoded and Match has searched for the lot, preparing is blocked.
        let blocked: unknown
        const prepared = await processingCheckpoint(
          async () => {
            const { revision } = (await request(`/batches/${batch.id}`)).value
            const selection = { expected_batch_revision: revision, selected_lot_ids: [lot.id] }
            const reviewed = await request(`/batches/${batch.id}/reviews`, selection)
            if (reviewed.value.code === 'revision_conflict') return reviewed.value
            assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
            const result = await request(`/batches/${batch.id}/preparations`, selection)
            blocked = result.value
            if (result.value.status !== 'prepared') await delay(500)
            return result.value
          },
          (value) => value.status === 'prepared',
          60000,
        ).catch((error: unknown) => {
          throw new Error(`lot_not_prepared: ${JSON.stringify(blocked)}`, { cause: error })
        })
        const preview = prepared.preparation
        const approved = await request(`/preparations/${preview.id}/approvals`, {
          preparation_id: preview.id,
          expected_plan_sha256: preview.plan_sha256,
          expected_review_fingerprint: preview.review_fingerprint,
          selected_lot_ids: preview.selected_lot_ids,
          expected_target_revision: preview.target_revision,
        })
        assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
        const run = (await request(`/runs/${approved.value.run_id}`)).value
        const started = await request(`/runs/${run.run_id}/start`, {
          expected_run_revision: run.revision,
        })
        assert.strictEqual(started.status, 200, JSON.stringify(started.value))
        const settled = await processingCheckpoint(
          async () => (await request(`/runs/${run.run_id}`)).value,
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        const confirmed = settled.supported_effects
          .filter((effect: { certainty: string }) => effect.certainty === 'confirmed')
          .map((effect: { kind: string }) => effect.kind)
        for (const kind of [
          'part_image',
          'create_stock',
          'link_stock_barcode',
          'stock_attachment',
        ]) {
          assert.ok(confirmed.includes(kind), `${kind}: ${JSON.stringify(settled)}`)
        }
        const before = await running()
        await writeFile(join(root, 'runtime.json'), '{"revision":7}')
        await writeFile(source, original)
        await delay(1000)
        assert.deepEqual(await running(), before)
        await writeFile(
          source,
          Buffer.concat([
            original,
            Buffer.from('\n// Controlled development source-reload qualification.\n'),
          ]),
        )
        modified = true
        const after = await processingCheckpoint(
          running,
          (value) => pid(value, 'api') !== pid(before, 'api'),
          30000,
        )
        assert.strictEqual(pid(after, 'ui'), pid(before, 'ui'))
        assert.strictEqual(
          (await request(`/batches/${batch.id}`)).value.title,
          'Retained full-stack smoke',
        )
        await writeFile(
          source,
          Buffer.concat([original, Buffer.from('\nthis is invalid TypeScript !!!\n')]),
        )
        await processingCheckpoint(
          async () => output,
          (value) => value.includes('Application reload failed;'),
          30000,
        )
        assert.strictEqual(child!.exitCode, null)
        await writeFile(source, original)
        modified = false
        await processingCheckpoint(
          running,
          (value) => pid(value, 'api') !== pid(after, 'api'),
          30000,
        )
        const final = await running()
        const beforeUpgradeMedia = (await request(`/batches/${batch.id}/media`)).value
        await stop()
        await expect(access(join(root, 'supervisor.lock'))).rejects.toMatchObject({
          code: 'ENOENT',
        })
        for (const owned of final.children) {
          expect(() => process.kill(owned.pid, 0)).toThrow(
            expect.objectContaining({ code: 'ESRCH' }),
          )
        }
        await expect(fetch(origin)).rejects.toThrow()
        const legacy = await provisionLegacyDevApi(root, process.env.INTAKE_TEST_ADMIN_URL!)
        const legacyRuntime = database(legacy.apiUrl)
        try {
          await expect(
            legacyRuntime.pool.query('SELECT 1 FROM capture_context LIMIT 1'),
          ).rejects.toMatchObject({
            code: '42501',
          })
        } finally {
          await legacyRuntime.close()
        }
        const upgradeUploadKey = randomUUID()
        let legacyOutput = ''
        const legacyWeb = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
          cwd: join(repository, 'intake-server'),
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            INTAKE_ORIGIN: origin,
            INTAKE_DATABASE_URL: legacy.apiUrl,
            INTAKE_ACTOR_ID: legacy.identity.actor,
            INTAKE_TARGET_ID: legacy.identity.target,
            INTAKE_TARGET_CONTEXT_ID: legacy.identity.context,
            INTAKE_CREDENTIAL_REF: 'owned_legacy_fixture',
            INTAKE_DEV_API_KEY: legacy.readKey,
            INTAKE_BLOB_ROOT: legacy.blobRoot,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        for (const stream of [legacyWeb.stdout!, legacyWeb.stderr!]) {
          stream.on('data', (bytes) => {
            legacyOutput = (legacyOutput + bytes.toString()).slice(-8192)
          })
        }
        try {
          await processingCheckpoint(
            async () => {
              assert.strictEqual(legacyWeb.exitCode, null, legacyOutput)
              return legacyOutput
            },
            (value) => value.includes('"web_ready"'),
          )
          const legacyBootstrap = (await request('/bootstrap')).value
          token = legacyBootstrap.csrf_token
          history = legacyBootstrap.history_id
          const failedPhoto = await fetch(`${origin}/api/v1/batches/${batch.id}/media/originals`, {
            method: 'POST',
            headers: {
              origin,
              ...clientLevel,
              [HISTORY_HEADER]: history,
              'x-intake-csrf': token,
              'idempotency-key': upgradeUploadKey,
              'content-type': 'application/octet-stream',
              'x-intake-media-revision': beforeUpgradeMedia.revision,
              'x-intake-media-label': 'Upgrade PNG',
            },
            body: new Uint8Array(png),
          })
          assert.strictEqual(failedPhoto.status, 500)
        } finally {
          if (legacyWeb.exitCode === null && legacyWeb.signalCode === null) {
            const closed = once(legacyWeb, 'close', { signal: AbortSignal.timeout(10000) })
            legacyWeb.kill('SIGTERM')
            assert.strictEqual((await closed)[0], 0)
          }
        }
        await start()
        assert.strictEqual(
          (await request(`/batches/${batch.id}`)).value.title,
          'Retained full-stack smoke',
        )
        const mediaAfterUpgrade = await request(`/batches/${batch.id}/media`)
        assert.strictEqual(mediaAfterUpgrade.status, 200)
        assert.strictEqual(mediaAfterUpgrade.value.revision, beforeUpgradeMedia.revision)
        const photoAfterUpgrade = await fetch(
          `${origin}/api/v1/batches/${batch.id}/media/originals`,
          {
            method: 'POST',
            headers: {
              origin,
              ...clientLevel,
              [HISTORY_HEADER]: history,
              'x-intake-csrf': token,
              'idempotency-key': upgradeUploadKey,
              'content-type': 'application/octet-stream',
              'x-intake-media-revision': mediaAfterUpgrade.value.revision,
              'x-intake-media-label': 'Upgrade PNG',
            },
            body: new Uint8Array(png),
          },
        )
        assert.strictEqual(photoAfterUpgrade.status, 200)
        const received = await photoAfterUpgrade.json()
        await processingCheckpoint(
          async () => (await request(`/batches/${batch.id}/media`)).value,
          (value) =>
            value.evidence.some(
              (entry: { id: string; versions: { state: string }[] }) =>
                entry.id === received.evidence_id &&
                entry.versions.some((version) => version.state === 'ready'),
            ),
        )
        const groupInput = (await request(`/batches/${batch.id}/media`)).value
        const grouped = await request(`/batches/${batch.id}/media/commands`, {
          expected_revision: groupInput.revision,
          change: { kind: 'group', label: 'New group after upgrade' },
        })
        assert.strictEqual(grouped.status, 200, JSON.stringify(grouped.value))
        await stop()
      } finally {
        if (modified) {
          await writeFile(source, original)
        }
        await stop()
      }
    },
  )
})
