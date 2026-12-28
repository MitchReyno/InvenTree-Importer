import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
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
  const root = await mkdtemp(join(tmpdir(), 'writer-setup-'))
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
})
