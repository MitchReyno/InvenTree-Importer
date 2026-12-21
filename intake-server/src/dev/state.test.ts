import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EFFECTS_CAPABILITY,
  OWNED_FOURTH_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import {
  namespaceSnapshot,
  writeEarlierMockNamespace,
} from '#test/support/earlier-mock-namespace.ts'
import { parseDevState } from './state.ts'

useSystemClock()

describe('state', () => {
  const DATABASE = `intake_dev_${'a'.repeat(32)}`
  const IDS = {
    actor: '00000000-0000-4000-8000-000000000001',
    target: '00000000-0000-4000-8000-000000000002',
    context: '00000000-0000-4000-8000-000000000003',
    deployment: '00000000-0000-4000-8000-000000000004',
  }

  function runtime(role: string) {
    return `postgres://intake_${role}:p@127.0.0.1:55433/${DATABASE}`
  }

  /** A mock (v1) state as first setup writes it, for the given effects capability. */
  function mockState(root: string, capability: string) {
    const fourth = capability === OWNED_FOURTH_EFFECTS_CAPABILITY
    const runnerConfig = {
      runnerDatabaseUrl: runtime('runner'),
      schedulerDatabaseUrl: runtime('scheduler'),
      applyDatabaseUrl: runtime('apply'),
      gateRoot: join(root, 'retained/gate'),
      deploymentId: IDS.deployment,
      profile: {
        kind: 'owned-disposable',
        targetId: IDS.target,
        contextId: IDS.context,
        origin: 'http://127.0.0.1:4351',
        protectedOrigins: ['https://protected.invalid'],
        credential: fourth ? FAKE_WRITER_TOKEN : 'owned-fake-token',
        attachmentCapability: MEDIA_CAPABILITY,
        effectsCapability: capability,
      },
      mediaBlobRoot: join(root, 'retained/blobs'),
    }
    return {
      version: 1,
      databaseName: DATABASE,
      identity: { actor: IDS.actor, target: IDS.target, context: IDS.context },
      apiUrl: runtime('api'),
      processingUrl: runtime('processing'),
      mediaUrl: runtime('media'),
      fakeUrl: runtime('fake'),
      runnerConfig,
      runnerConfigPath: join(root, 'retained/runner.json'),
      blobRoot: join(root, 'retained/blobs'),
      channelSecret: 'c'.repeat(64),
      ...(fourth ? { readKey: FAKE_READER_TOKEN } : {}),
    }
  }

  async function namespace() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-state-')))
    await mkdir(join(root, 'retained'), { mode: 0o700 })
    return root
  }

  async function withRunner(state: ReturnType<typeof mockState>) {
    await writeFile(state.runnerConfigPath, JSON.stringify(state.runnerConfig), { mode: 0o600 })
    return JSON.stringify(state)
  }

  for (const capability of [EFFECTS_CAPABILITY, STAGE_EFFECTS_CAPABILITY] as const) {
    test(`a retained mock namespace on ${capability} is refused as an earlier effects build`, async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-state-')))
      try {
        const text = await writeEarlierMockNamespace(root, capability, DATABASE)
        const before = await namespaceSnapshot(root)
        await expect(parseDevState(root, text)).rejects.toThrow(
          /^development_state_earlier_effects_build$/,
        )
        assert.deepEqual(await namespaceSnapshot(root), before)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  test("a mock namespace on effects plan 4 keeps the fake's writer token for the runner and its reader token for the web", async () => {
    const root = await namespace()
    try {
      const state = mockState(root, OWNED_FOURTH_EFFECTS_CAPABILITY)
      const read = await parseDevState(root, await withRunner(state))
      assert.strictEqual(read.version, 1)
      if (read.version === 1) {
        assert.strictEqual(read.readKey, FAKE_READER_TOKEN)
        assert.strictEqual(read.runnerConfig.profile.credential, FAKE_WRITER_TOKEN)
        assert.strictEqual(
          read.runnerConfig.profile.effectsCapability,
          OWNED_FOURTH_EFFECTS_CAPABILITY,
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a mock namespace on effects plan 4 names no verify-only runner and reads with the reader token only', async () => {
    const root = await namespace()
    try {
      const state = mockState(root, OWNED_FOURTH_EFFECTS_CAPABILITY)
      await withRunner(state)
      const verify = { ...state, verifyRunnerConfigPath: join(root, 'retained/verify.json') }
      await expect(parseDevState(root, JSON.stringify(verify))).rejects.toThrow(/invalid_dev_paths/)
      for (const readKey of [undefined, FAKE_WRITER_TOKEN, 'owned-fake-token']) {
        const keyed = { ...state, readKey }
        await expect(parseDevState(root, JSON.stringify(keyed))).rejects.toThrow(
          /invalid_dev_profile/,
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
