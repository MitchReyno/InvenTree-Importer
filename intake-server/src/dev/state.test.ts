import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OWNED_FIFTH_EFFECTS_CAPABILITY,
  OWNED_FOURTH_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { loggedErrorLine } from '#test/support/logs.ts'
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

  /** A mock (v1) state as first setup writes it. */
  function mockState(root: string) {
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
        credential: FAKE_WRITER_TOKEN,
        attachmentCapability: MEDIA_CAPABILITY,
        effectsCapability: OWNED_FIFTH_EFFECTS_CAPABILITY as string,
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
      readKey: FAKE_READER_TOKEN,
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

  /** A state for an external server, as first setup writes it. */
  function externalState(root: string, target: Record<string, unknown>) {
    return {
      version: 2,
      databaseName: DATABASE,
      identity: { actor: IDS.actor, target: IDS.target, context: IDS.context },
      apiUrl: runtime('api'),
      processingUrl: runtime('processing'),
      mediaUrl: runtime('media'),
      schedulerUrl: runtime('scheduler'),
      blobRoot: join(root, 'retained/blobs'),
      channelSecret: 'c'.repeat(64),
      target: {
        kind: 'read-only',
        origin: 'https://inventory.example.invalid',
        credentialRef: 'synthetic',
        ...target,
      },
    }
  }

  test('only a live app may hold a writer for an external server', async () => {
    const root = '/state/live'
    const writer = {
      runnerUrl: runtime('runner'),
      applyUrl: runtime('apply'),
      deploymentId: IDS.deployment,
      runnerConfigPath: join(root, 'retained/runner.json'),
    }
    const live = externalState(root, { live: true })
    const parse = async (state: object): Promise<object> =>
      parseDevState(root, JSON.stringify(state))
    assert.deepEqual(await parse({ ...live, writer }), { ...live, writer })
    assert.deepEqual(await parse(live), live)
    await expect(parse({ ...externalState(root, {}), writer })).rejects.toThrow(
      /^invalid_local_writer_state$/,
    )
    await expect(
      parse({ ...live, writer: { ...writer, runnerConfigPath: '/elsewhere/runner.json' } }),
    ).rejects.toThrow(/^invalid_local_writer_state$/)
    for (const mark of [false, 'true', 1]) {
      await expect(parse(externalState(root, { live: mark })), String(mark)).rejects.toThrow(
        /^invalid_readonly_dev_target$/,
      )
    }
  })

  test('a mock state on an earlier effects capability fails validation, not accepted', async () => {
    const root = await namespace()
    try {
      for (const earlier of [STAGE_EFFECTS_CAPABILITY, OWNED_FOURTH_EFFECTS_CAPABILITY]) {
        const state = mockState(root)
        state.runnerConfig.profile.effectsCapability = earlier
        await expect(parseDevState(root, await withRunner(state)), earlier).rejects.toThrow(
          /^invalid_dev_profile$/,
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("a mock namespace on effects plan 5 keeps the fake's writer token for the runner and its reader token for the web", async () => {
    const root = await namespace()
    try {
      const state = mockState(root)
      const read = await parseDevState(root, await withRunner(state))
      assert.strictEqual(read.version, 1)
      if (read.version === 1) {
        assert.strictEqual(read.readKey, FAKE_READER_TOKEN)
        assert.strictEqual(read.runnerConfig.profile.credential, FAKE_WRITER_TOKEN)
        assert.strictEqual(
          read.runnerConfig.profile.effectsCapability,
          OWNED_FIFTH_EFFECTS_CAPABILITY,
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a retained runner file malformed at a credential is refused without quoting it', async () => {
    const root = await namespace()
    try {
      const state = mockState(root)
      const text = await withRunner(state)
      await writeFile(state.runnerConfigPath, '{"credential":Zq7unregistered0123456789}')
      const error: unknown = await parseDevState(root, text).catch((caught: unknown) => caught)
      assert.instanceOf(error, Error)
      assert.strictEqual(error.message, 'invalid_dev_runner')
      assert.isUndefined(error.cause)
      assert.notInclude(loggedErrorLine(error), 'Zq7')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a mock namespace on effects plan 5 names no verify-only runner and reads with the reader token only', async () => {
    const root = await namespace()
    try {
      const state = mockState(root)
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
