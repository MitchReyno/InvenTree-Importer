import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireDesignatedApp, requireUndesignatedApp } from './writer-files.ts'

useSystemClock()

const LIVE = { target: { kind: 'read-only', live: true } }
const WRITER = { writer: { deploymentId: 'synthetic' } }

interface Files {
  initializing?: boolean
  app?: unknown
  activation?: boolean
}

async function withFiles(files: Files, run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'live-files-'))
  try {
    await mkdir(join(root, 'retained/gate'), { recursive: true })
    if (files.initializing) {
      await writeFile(join(root, 'initializing'), '')
    }
    if (files.app !== undefined) {
      await writeFile(join(root, 'app.json'), JSON.stringify(files.app))
    }
    if (files.activation) {
      await writeFile(join(root, 'retained/gate/activation.json'), '{}')
    }
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('writer-files', () => {
  // What a start and `pnpm dev:designate` each say to every state a live app can be left in.
  describe.each<[string, Files, string | null, string | null]>([
    ['a new directory', {}, 'live_app_not_designated', null],
    [
      'setup that stopped before app.json',
      { initializing: true },
      'live_app_not_designated',
      'live_app_setup_interrupted',
    ],
    ['no designation yet', { app: LIVE }, 'live_app_not_designated', null],
    [
      'a designation that never saved its writer',
      { app: LIVE, activation: true },
      'live_app_not_designated',
      null,
    ],
    [
      'a finished designation',
      { app: { ...LIVE, ...WRITER }, activation: true },
      null,
      'designation_exists',
    ],
    [
      'a gate deleted since',
      { app: { ...LIVE, ...WRITER } },
      'live_app_gate_missing',
      'live_app_gate_missing',
    ],
    [
      'an app that only reads',
      { app: { target: { kind: 'read-only' } } },
      'development_target_binding_changed',
      'development_target_binding_changed',
    ],
    [
      'the mock',
      { app: { version: 1 } },
      'development_target_binding_changed',
      'development_target_binding_changed',
    ],
  ])('%s', (_name, files, start, designate) => {
    test('answers a start and a designation', async () => {
      await withFiles(files, async (root) => {
        const before = await readdir(root, { recursive: true })
        const answers = [
          [requireDesignatedApp, start],
          [requireUndesignatedApp, designate],
        ] as const
        for (const [ask, refusal] of answers) {
          if (refusal) {
            await expect(ask(root)).rejects.toThrow(new RegExp(`^${refusal}$`))
          } else {
            await ask(root)
          }
        }
        assert.deepEqual(await readdir(root, { recursive: true }), before, 'asking changes nothing')
      })
    })
  })
})
