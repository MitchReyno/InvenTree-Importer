import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OWNED_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from './fake-tokens.ts'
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
        effectsCapability: OWNED_EFFECTS_CAPABILITY as string,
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

  test('an app set up before the scheduler was removed still reads, whichever InvenTree it uses', async () => {
    const root = await namespace()
    try {
      const mock = mockState(root)
      Object.assign(mock.runnerConfig, { schedulerDatabaseUrl: runtime('scheduler') })
      const external = {
        ...externalState(root, { live: true }),
        schedulerUrl: runtime('scheduler'),
      }
      const local = {
        ...externalState(root, { kind: 'local-inventree' }),
        version: 3,
        instanceId: '1'.repeat(32),
        schedulerUrl: runtime('scheduler'),
      }
      local.target.origin = 'http://127.0.0.1:4320'
      local.target.credentialRef = 'local_inventree_dev'

      for (const text of [
        await withRunner(mock),
        JSON.stringify(external),
        JSON.stringify(local),
      ]) {
        assert.deepEqual(await parseDevState(root, text), JSON.parse(text))
      }
      // The runner's own file and the state must still agree, that URL included.
      delete (mock.runnerConfig as Record<string, unknown>).schedulerDatabaseUrl
      await expect(parseDevState(root, JSON.stringify(mock))).rejects.toThrow(
        /^dev_runner_binding_changed$/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a mock state on an earlier effects or media capability fails validation, not accepted', async () => {
    const root = await namespace()
    try {
      for (const earlier of ['owned-fake-effects/3', 'owned-fake-effects/4']) {
        const state = mockState(root)
        state.runnerConfig.profile.effectsCapability = earlier
        await expect(parseDevState(root, await withRunner(state)), earlier).rejects.toThrow(
          /^invalid_dev_profile$/,
        )
      }
      const media = mockState(root)
      Object.assign(media.runnerConfig.profile, { attachmentCapability: 'owned-fake-media/1' })
      await expect(parseDevState(root, await withRunner(media))).rejects.toThrow(
        /^invalid_dev_profile$/,
      )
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
        assert.strictEqual(read.runnerConfig.profile.effectsCapability, OWNED_EFFECTS_CAPABILITY)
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

  test('a mock namespace on effects plan 5 reads with the reader token only', async () => {
    const root = await namespace()
    try {
      const state = mockState(root)
      await withRunner(state)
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
