import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRunnerConfig, runnerReadyLine } from '#/review/runner-config.ts'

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
    kind: 'owned-disposable',
    origin: 'http://127.0.0.1:4311',
    protectedOrigins: ['https://protected.invalid'],
    effectsCapability: 'owned-fake-effects/3',
  }
  const DESIGNATED = {
    kind: 'designated-inventree',
    origin: 'https://inventory.example',
    protectedOrigins: ['http://127.0.0.1:4300'],
    effectsCapability: 'inventree-effects/1',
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

  test('a runner profile that is neither owned loopback nor designated is refused', async () => {
    const refused: [string, unknown][] = [
      ['read-only profile', config({ ...OWNED, kind: 'protected-read-only' })],
      ['unknown profile', config({ ...OWNED, kind: 'real-inventree' })],
      [
        'owned profile on a public origin',
        config({ ...OWNED, origin: 'https://inventory.example' }),
      ],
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
