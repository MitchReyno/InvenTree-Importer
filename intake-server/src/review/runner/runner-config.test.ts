import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEDIA_CAPABILITY, MEDIA_EXECUTOR_BUILD } from '#/execution/media-plan.ts'
import { EXECUTOR_BUILD } from '#/execution/plan.ts'
import { readRunnerConfig, runnerBuild, runnerReadyLine } from './runner-config.ts'

describe('runner-config', () => {
  const TARGET = '00000000-0000-4000-8000-000000000011'
  const CONTEXT = '00000000-0000-4000-8000-000000000012'
  const DEPLOYMENT = '00000000-0000-4000-8000-000000000013'

  function config(profile: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
      runnerDatabaseUrl: 'postgresql://runner:secret@127.0.0.1/intake_dev',
      schedulerDatabaseUrl: 'postgresql://scheduler:secret@127.0.0.1/intake_dev',
      applyDatabaseUrl: 'postgresql://apply:secret@127.0.0.1/intake_dev',
      gateRoot: '/private/gate',
      deploymentId: DEPLOYMENT,
      profile: { targetId: TARGET, contextId: CONTEXT, credential: 'synthetic-writer', ...profile },
      ...extra,
    }
  }

  const OWNED = {
    kind: 'owned-disposable' as const,
    origin: 'http://127.0.0.1:4311',
    protectedOrigins: ['https://protected.invalid'],
    effectsCapability: 'owned-fake-effects/3' as const,
  }
  const DESIGNATED = {
    kind: 'designated-inventree' as const,
    origin: 'https://inventory.example',
    protectedOrigins: ['http://127.0.0.1:4300'],
    effectsCapability: 'inventree-effects/2' as const,
  }

  async function withConfig<T>(value: unknown, read: (path: string) => Promise<T>) {
    const root = await mkdtemp(join(tmpdir(), 'runner-config-'))
    const path = join(root, 'runner.json')
    try {
      await writeFile(path, JSON.stringify(value), { mode: 0o600 })
      return await read(path)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  test('an owned loopback runner keeps its configuration as before', async () => {
    const read = await withConfig(config(OWNED), readRunnerConfig)

    assert.deepEqual(read.profile, {
      ...OWNED,
      targetId: TARGET,
      contextId: CONTEXT,
      credential: 'synthetic-writer',
    })
  })

  test('a designated runner is accepted for an HTTPS origin or the local stack, unbound until checked', async () => {
    for (const origin of ['https://inventory.example', 'http://127.0.0.1:4320']) {
      const read = await withConfig(config({ ...DESIGNATED, origin }), readRunnerConfig)

      assert.deepEqual(read.profile, {
        ...DESIGNATED,
        origin,
        targetId: TARGET,
        contextId: CONTEXT,
        credential: 'synthetic-writer',
      })
      assert.strictEqual(
        read.profile.designatedOrigin,
        undefined,
        'only the database binds the origin',
      )
    }
  })

  test('a designated runner keeps the capability its configuration names', async () => {
    const fourth = { ...DESIGNATED, effectsCapability: 'inventree-effects/1' }
    const read = await withConfig(config(fourth), readRunnerConfig)
    assert.strictEqual(read.profile.effectsCapability, 'inventree-effects/1')
    assert.strictEqual(runnerBuild(read), 'bench-effects/4')
    const fifth = await withConfig(config(DESIGNATED), readRunnerConfig)
    assert.strictEqual(runnerBuild(fifth), 'bench-effects/5')
  })

  test('a runner without an effects capability serves media, or stock alone', async () => {
    const owned = { ...OWNED, effectsCapability: undefined }
    const stock = await withConfig(config(owned), readRunnerConfig)
    assert.strictEqual(runnerBuild(stock), EXECUTOR_BUILD)
    const media = config(
      { ...owned, attachmentCapability: MEDIA_CAPABILITY },
      { mediaBlobRoot: '/private/blobs' },
    )
    assert.strictEqual(runnerBuild(await withConfig(media, readRunnerConfig)), MEDIA_EXECUTOR_BUILD)
  })

  test('a runner profile that is neither owned loopback nor designated is refused', async () => {
    const refused: [string, unknown][] = [
      ['read-only profile', config({ ...OWNED, kind: 'protected-read-only' })],
      ['unknown profile', config({ ...OWNED, kind: 'real-inventree' })],
      [
        'owned profile on a public origin',
        config({ ...OWNED, origin: 'https://inventory.example' }),
      ],
      ['owned profile on the IPv6 loopback', config({ ...OWNED, origin: 'http://[::1]:4310' })],
      ['owned profile without protected origins', config({ ...OWNED, protectedOrigins: [] })],
      ['designated plain HTTP', config({ ...DESIGNATED, origin: 'http://inventory.example' })],
      [
        'designated other loopback port',
        config({ ...DESIGNATED, origin: 'http://127.0.0.1:4321' }),
      ],
      ['designated localhost', config({ ...DESIGNATED, origin: 'http://localhost:4320' })],
      [
        'designated non-canonical origin',
        config({ ...DESIGNATED, origin: 'https://Inventory.example/' }),
      ],
      ['designated without protected origins', config({ ...DESIGNATED, protectedOrigins: [] })],
      [
        'designated protecting itself',
        config({
          ...DESIGNATED,
          protectedOrigins: ['https://inventory.example'],
        }),
      ],
      [
        'designated owned-fake capability',
        config({
          ...DESIGNATED,
          effectsCapability: 'owned-fake-effects/3',
        }),
      ],
      ['designated without a capability', config({ ...DESIGNATED, effectsCapability: undefined })],
      [
        'designated media capability',
        config({
          ...DESIGNATED,
          attachmentCapability: 'owned-fake-media/1',
        }),
      ],
      [
        'designated self-asserted binding',
        config({
          ...DESIGNATED,
          designatedOrigin: 'https://inventory.example',
        }),
      ],
      [
        'owned inventree capability',
        config({ ...OWNED, effectsCapability: 'inventree-effects/1' }),
      ],
    ]
    for (const [name, value] of refused) {
      await expect(withConfig(value, readRunnerConfig), name).rejects.toThrow(
        /apply_runner_profile_refused|unsupported_effects_capability/,
      )
    }
  })

  test('an owned runner holding owned-fake-effects/4 is accepted, with or without owned media', async () => {
    const fourth = { ...OWNED, effectsCapability: 'owned-fake-effects/4' }
    const read = await withConfig(config(fourth), readRunnerConfig)
    assert.strictEqual(read.profile.effectsCapability, 'owned-fake-effects/4')
    // `/4` uploads through `/api/attachment/`, so its approved bytes need no owned media endpoint.
    const blobs = await withConfig(
      config(fourth, { mediaBlobRoot: '/private/blobs' }),
      readRunnerConfig,
    )
    assert.strictEqual(blobs.mediaBlobRoot, '/private/blobs')
    assert.strictEqual(blobs.profile.attachmentCapability, undefined)
  })

  test('a designated runner may read approved bytes from a blob root, never an owned media endpoint', async () => {
    const read = await withConfig(
      config(DESIGNATED, { mediaBlobRoot: '/private/blobs' }),
      readRunnerConfig,
    )
    assert.strictEqual(read.mediaBlobRoot, '/private/blobs')
    assert.strictEqual(read.profile.attachmentCapability, undefined)
    await expect(
      withConfig(config(OWNED, { mediaBlobRoot: '/private/blobs' }), readRunnerConfig),
    ).rejects.toThrow(/media_capability_required/)
  })

  test('the ready line names the runner’s profile kind', () => {
    assert.strictEqual(
      runnerReadyLine({ kind: 'designated-inventree' }),
      'Bench Intake manual runner ready (designated-inventree).',
    )
    assert.strictEqual(
      runnerReadyLine({ kind: 'owned-disposable' }),
      'Bench Intake manual runner ready (owned-disposable).',
    )
  })
})
