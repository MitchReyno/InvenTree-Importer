import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import type { DevState } from './state.ts'
import type { DevelopmentTarget } from './target.ts'
import { requireWriterState, writerSetup } from './writer-setup.ts'

useSystemClock()

const EXTERNAL = {
  kind: 'read-only',
  origin: 'https://inventory.example.invalid',
  credentialRef: 'synthetic',
}
const LIVE = { version: 2, target: { ...EXTERNAL, live: true } } as DevState
const STARTING = { INTAKE_INVENTREE_WRITABLE: '1', INTAKE_ORIGIN: 'http://127.0.0.1:4330' }

/** Every refusal here comes before the database is asked anything. */
const UNUSED_POOL = {} as Pool

async function withRunnerFile(run: (root: string, kept: () => Promise<string[]>) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'writer-setup-')))
  try {
    await mkdir(join(root, 'retained'))
    await writeFile(join(root, 'retained/runner.json'), '{}')
    await run(root, () => readdir(join(root, 'retained')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('writer-setup', () => {
  test('a start that does not write leaves no runner configuration', async () => {
    for (const state of [LIVE, { version: 3 } as DevState]) {
      await withRunnerFile(async (root, kept) => {
        await writerSetup(UNUSED_POOL, root, state, {})
        assert.deepEqual(await kept(), [])
      })
    }
  })

  test('an app with no designated server has no writer step, whatever it is told', async () => {
    for (const state of [{ version: 1 }, { version: 2, target: EXTERNAL }]) {
      await withRunnerFile(async (root, kept) => {
        await writerSetup(UNUSED_POOL, root, state as DevState, STARTING)
        assert.deepEqual(await kept(), ['runner.json'])
      })
    }
  })

  test('a live app needs a private token file, and never names it', async () => {
    await withRunnerFile(async (root) => {
      const shared = join(root, 'shared-token')
      await writeFile(shared, 'inv-synthetic', { mode: 0o644 })
      for (const path of [undefined, join(root, 'absent'), shared]) {
        await expect(
          writerSetup(UNUSED_POOL, root, LIVE, {
            ...STARTING,
            INTAKE_INVENTREE_WRITER_TOKEN_FILE: path,
          }),
        ).rejects.toThrow(/^designation_token_file_refused$/)
      }
    })
  })

  test('a live app starts only once designated, and only a live app is designated', async () => {
    const reading = EXTERNAL as DevelopmentTarget
    const live = { ...EXTERNAL, live: true } as DevelopmentTarget
    const command = { INTAKE_DESIGNATE_LABEL: '' }
    await withRunnerFile(async (root) => {
      await requireWriterState(root, { kind: 'fake' }, STARTING)
      await requireWriterState(root, reading, {})
      await requireWriterState(root, live, command)
      await expect(requireWriterState(root, live, STARTING)).rejects.toThrow(
        /^live_app_not_designated$/,
      )
      await expect(requireWriterState(root, reading, command)).rejects.toThrow(
        /^live_settings_required$/,
      )
    })
  })

  const DATABASE = `intake_dev_${'a'.repeat(32)}`
  const ID = (last: number) => `00000000-0000-4000-8000-00000000000${last}`
  const role = (name: string) => `postgres://intake_${name}:p@127.0.0.1:55433/${DATABASE}`

  /** app.json for a live app whose server has not been designated. */
  function prepared(root: string) {
    return {
      ...LIVE,
      databaseName: DATABASE,
      identity: { actor: ID(1), target: ID(2), context: ID(3) },
      apiUrl: role('api'),
      processingUrl: role('processing'),
      mediaUrl: role('media'),
      schedulerUrl: role('scheduler'),
      blobRoot: join(root, 'retained/blobs'),
      channelSecret: 'c'.repeat(64),
    } as DevState
  }

  /** Grants the setup lock and nothing else: a step that asks for more fails the test. */
  function lockOnlyPool() {
    const asked: string[] = []
    const client = {
      query: async (text: string) => {
        asked.push(text)
      },
      release: () => {},
    }
    return { asked, pool: { connect: async () => client } as unknown as Pool }
  }

  test('each live step reads the app again under the lock, and is refused before it changes anything', async () => {
    await withRunnerFile(async (root, kept) => {
      const token = join(root, 'token')
      await writeFile(token, 'inv-synthetic', { mode: 0o600 })
      const starting = { ...STARTING, INTAKE_INVENTREE_WRITER_TOKEN_FILE: token }
      const command = {
        INTAKE_INVENTREE_WRITER_TOKEN_FILE: token,
        INTAKE_DESIGNATE_ORIGIN: 'https://another.example.invalid',
        INTAKE_DESIGNATE_LABEL: 'Workshop',
        INTAKE_DEV_API_KEY: 'inv-synthetic-reader',
      }
      const state = prepared(root)
      const other = { ...state, databaseName: `intake_dev_${'b'.repeat(32)}` } as DevState
      await writeFile(join(root, 'app.json'), JSON.stringify(state), { mode: 0o600 })
      for (const [from, env, code] of [
        [state, starting, 'live_app_not_designated'],
        [state, command, 'designation_not_confirmed'],
        [other, starting, 'local_dev_state_changed'],
        [other, command, 'local_dev_state_changed'],
      ] as const) {
        const { asked, pool } = lockOnlyPool()
        await expect(writerSetup(pool, root, from, env)).rejects.toThrow(new RegExp(`^${code}$`))
        assert.match(asked[1] ?? '', /pg_advisory_lock/)
        assert.match(asked[2] ?? '', /pg_advisory_unlock/)
        assert.deepEqual(await kept(), ['runner.json'])
      }
    })
  })

  test('the local step refuses an app that is no longer the one setup prepared', async () => {
    await withRunnerFile(async (root) => {
      const devState = join(root, 'dev-state')
      await mkdir(devState, { mode: 0o700 })
      const token = (digit: string) => `inv-2-${digit.repeat(20)}.${digit.repeat(40)}-20261106`
      await writeFile(
        join(devState, 'inventree-dev.json'),
        JSON.stringify({ tokens: { reader: token('4'), writer: token('5') } }),
        { mode: 0o600 },
      )
      await writeFile(join(root, 'app.json'), JSON.stringify(prepared(root)), { mode: 0o600 })
      const local = { version: 3, databaseName: DATABASE } as DevState
      const env = { ...STARTING, INTAKE_DEV_STATE: devState }
      await expect(writerSetup(lockOnlyPool().pool, root, local, env)).rejects.toThrow(
        /^local_dev_state_changed$/,
      )
    })
  })
})
