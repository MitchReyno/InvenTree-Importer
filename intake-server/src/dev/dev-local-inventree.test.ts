import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLocalInventree, readLocalWriter } from '#/dev/local-inventree.ts'
import { readDevState } from '#/dev/state.ts'

useSystemClock()

describe('dev-local-inventree', () => {
  const token = (letter: string) => `inv-${letter.repeat(40)}-20261106`
  const local = {
    version: 1,
    instance_id: '1'.repeat(32),
    image:
      'inventree/inventree@sha256:36027b18ac12e428d0adeda1428325a79c915d571f9c22e2efa0d736f68a3d53',
    db_password: '1'.repeat(48),
    secret_key: '2'.repeat(64),
    admin_password: '3'.repeat(24),
    initialized: true,
    tokens: { reader: token('r'), writer: token('w') },
  }

  function directory() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-inventree-')))
    const state = join(root, 'state')
    mkdirSync(state, { mode: 0o700 })
    return { root, state }
  }

  test('the local instance and its read token come from private state only', async () => {
    const { root, state } = directory()
    try {
      await expect(readLocalInventree({ INTAKE_DEV_STATE: state })).rejects.toThrow(
        /local_inventree_not_ready_run_up/,
      )
      writeFileSync(join(state, 'inventree-dev.json'), JSON.stringify({ ...local, tokens: null }), {
        mode: 0o600,
      })
      await expect(readLocalInventree({ INTAKE_DEV_STATE: state })).rejects.toThrow(
        /local_inventree_not_ready_run_up/,
      )
      rmSync(join(state, 'inventree-dev.json'))
      writeFileSync(join(state, 'inventree-dev.json'), JSON.stringify(local), { mode: 0o644 })
      await expect(readLocalInventree({ INTAKE_DEV_STATE: state })).rejects.toThrow(
        /private_owned_state_required/,
      )
      rmSync(join(state, 'inventree-dev.json'))
      writeFileSync(join(state, 'inventree-dev.json'), JSON.stringify(local), { mode: 0o600 })
      const read = await readLocalInventree({ INTAKE_DEV_STATE: state })
      assert.deepEqual(read, { instanceId: local.instance_id, readToken: local.tokens.reader })
      // The read path never carries the writer token; only setup's writer read does.
      assert.strictEqual(JSON.stringify(read).includes(local.tokens.writer), false)
      assert.deepEqual(await readLocalWriter({ INTAKE_DEV_STATE: state }), {
        writerToken: local.tokens.writer,
        readerToken: local.tokens.reader,
      })
      rmSync(join(state, 'inventree-dev.json'))
      writeFileSync(
        join(state, 'inventree-dev.json'),
        JSON.stringify({ ...local, tokens: { reader: local.tokens.reader } }),
        { mode: 0o600 },
      )
      await expect(readLocalWriter({ INTAKE_DEV_STATE: state })).rejects.toThrow(
        /local_inventree_not_ready_run_up/,
      )
    } finally {
      rmSync(root, { recursive: true })
    }
  })

  test('version 3 app state binds the fixed local target and its instance', async () => {
    const { root } = directory()
    try {
      const app = join(root, 'app')
      mkdirSync(app, { mode: 0o700 })
      const url = (user: string) =>
        `postgresql://${user}:x@127.0.0.1:55433/intake_dev_${'a'.repeat(32)}`
      const state = {
        version: 3,
        serverId: 'd'.repeat(32),
        instanceId: '1'.repeat(32),
        databaseName: `intake_dev_${'a'.repeat(32)}`,
        identity: {
          actor: '00000000-0000-4000-8000-000000000001',
          target: '00000000-0000-4000-8000-000000000002',
          context: '00000000-0000-4000-8000-000000000003',
        },
        target: {
          kind: 'local-inventree',
          origin: 'http://127.0.0.1:4320',
          credentialRef: 'local_inventree_dev',
        },
        apiUrl: url('intake_api'),
        processingUrl: url('intake_processing'),
        mediaUrl: url('intake_media'),
        schedulerUrl: url('intake_scheduler'),
        blobRoot: join(app, 'retained/blobs'),
        channelSecret: 'f'.repeat(64),
      }
      writeFileSync(join(app, 'app.json'), JSON.stringify(state), { mode: 0o600 })
      const loaded = await readDevState(app)
      assert.strictEqual(loaded.version, 3)
      // A writable local state names its runner's roles, deployment and private config; no token.
      const writer = {
        runnerUrl: url('intake_runner'),
        applyUrl: url('intake_apply'),
        deploymentId: '00000000-0000-4000-8000-000000000004',
        runnerConfigPath: join(app, 'retained/runner.json'),
      }
      rmSync(join(app, 'app.json'))
      writeFileSync(join(app, 'app.json'), JSON.stringify({ ...state, writer }), { mode: 0o600 })
      const writable = await readDevState(app)
      assert.strictEqual(
        writable.version === 3 && writable.writer?.deploymentId,
        writer.deploymentId,
      )
      for (const broken of [
        { ...state, target: { ...state.target, origin: 'https://inventory.example.invalid' } },
        { ...state, instanceId: 'short' },
        { ...state, writer: { ...writer, runnerConfigPath: join(root, 'elsewhere.json') } },
        { ...state, writer: { ...writer, deploymentId: 'x' } },
        { ...state, writer: { ...writer, credential: token('w') } },
        { ...state, writer: { ...writer, runnerUrl: 'postgresql://intake_runner:x@db.invalid/x' } },
      ]) {
        rmSync(join(app, 'app.json'))
        writeFileSync(join(app, 'app.json'), JSON.stringify(broken), { mode: 0o600 })
        await expect(readDevState(app)).rejects.toThrow(
          /invalid_readonly_dev_target|invalid_dev_state|invalid_local_writer_state|owned_dev_database_required/,
        )
      }
    } finally {
      rmSync(root, { recursive: true })
    }
  })
})
