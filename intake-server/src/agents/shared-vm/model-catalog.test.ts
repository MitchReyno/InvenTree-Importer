import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '@invimport/test-kit/io'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { startSessionBridge, type BridgeCatalogAnswer } from '#/agents/shared-vm/coordinator.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import { startCatalogService } from './credentials/credential-catalog.ts'
import {
  CATALOG_PROTOCOL,
  guestCatalogAnswer,
  type GuestCatalogReader,
} from '#/agents/shared-vm/model-catalog.ts'

useSystemClock()

const VERSION_A = 'a1'.repeat(16)

describe('model-catalog', () => {
  const CATALOG_TIMING = { readMs: 6000, peerWaitMs: 500 }

  test('only the worker finds a list not listed: a guest saying so is refused', () => {
    expect(() => guestCatalogAnswer({ model_catalog_failure: 'not_listed' })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
  })

  test('a version 2 catalogue answer names its version and source, with exact keys', () => {
    const read = { version_id: VERSION_A, source: 'api', cli_version: null, raw: [] }
    assert.deepEqual(guestCatalogAnswer({ model_catalog: read }), {
      kind: 'read',
      read: { versionId: VERSION_A, source: 'api', cliVersion: null, raw: [] },
    })
    const refused = [
      // A version 1 answer, which names a generation.
      { generation: 'rev-a', cli_version: null, raw: [] },
      { ...read, version_id: 'rev-a' },
      { ...read, source: 'host' },
      { ...read, extra: true },
      { version_id: VERSION_A, cli_version: null, raw: [] },
    ]
    for (const answer of refused) {
      expect(() => guestCatalogAnswer({ model_catalog: answer })).toThrow(
        expect.objectContaining({
          message: 'invalid_model_catalog',
        }),
      )
    }
    expect(() => guestCatalogAnswer({ model_catalog_generation: VERSION_A })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
  })

  test(
    'an oversized answer, an outdated guest and an absent VM are refused with fixed codes',
    { timeout: 120000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'catalog-limits-'))
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const port = await freePort()
      const bridge = await startSessionBridge(
        join(root, 'bench-coordinator'),
        port,
        undefined,
        undefined,
        CATALOG_TIMING,
      )
      testCleanup(t).after(() => bridge.close())
      const versionId = 'd4'.repeat(16)
      // Nothing paired is connected.
      assert.deepEqual(await bridge.modelCatalog('codex', versionId), {
        kind: 'failure',
        failure: 'vm_unreachable',
      })

      // An older image's catalogue connection greets with version 1 and is refused.
      const older = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      testCleanup(t).after(() => older.destroy())
      older.on('error', () => older.destroy())
      await once(older, 'secureConnect')
      await new Frames(older).send({ ready: 'bench-model-catalog/1', provider: 'codex' })
      await once(older, 'close')
      assert.deepEqual(await bridge.modelCatalog('codex', versionId, undefined, 'api_key'), {
        kind: 'failure',
        failure: 'guest_outdated',
      })

      // A catalogue peer that never answers: an already-ended request sends it nothing, and a
      // live one gives up at its deadline and closes the connection.
      const silent = connect({
        ...(await pairing(join(root, 'bench-guest'))),
        port,
        host: '127.0.0.1',
        servername: 'bench-coordinator',
      })
      testCleanup(t).after(() => silent.destroy())
      await once(silent, 'secureConnect')
      await new Frames(silent).send({ ready: CATALOG_PROTOCOL, provider: 'claude' })
      let received = 0
      silent.on('data', () => received++)
      await delay(200)
      assert.deepEqual(await bridge.modelCatalog('claude', versionId, AbortSignal.abort()), {
        kind: 'failure',
        failure: 'timeout',
      })
      await delay(100)
      assert.strictEqual(received, 0)
      const asked = performance.now()
      assert.deepEqual(await bridge.modelCatalog('claude', versionId), {
        kind: 'failure',
        failure: 'timeout',
      })
      assert.ok(performance.now() - asked < CATALOG_TIMING.readMs + 500)
      await delay(100)
      assert.ok(received > 0)
      assert.ok(silent.destroyed || silent.readableEnded)

      // A guest reader whose list exceeds the frame: the guest answers malformed, never a cut list.
      const huge: GuestCatalogReader = {
        read: async (_signal, read) => ({
          versionId: read,
          source: 'cli',
          cliVersion: '0.166.0',
          raw: [
            {
              data: Array.from({ length: 2000 }, (_unused, i) => ({
                id: `m-${i}-${'x'.repeat(30)}`,
              })),
            },
          ],
        }),
      }
      const socket = join(root, 'catalog.sock')
      const server = await startCatalogService('codex', huge, join(root, 'bench-guest'), socket)
      assert.ok(server)
      testCleanup(t).after(() => server.close())
      const { connect: connectNet } = await import('node:net')
      const pump = connectNet(socket)
      const coordinator = connectNet(port, '127.0.0.1')
      testCleanup(t).after(() => {
        pump.destroy()
        coordinator.destroy()
      })
      pump.pipe(coordinator).pipe(pump)
      let answer: BridgeCatalogAnswer | undefined
      for (let i = 0; i < 40; i++) {
        answer = await bridge.modelCatalog('codex', versionId)
        if (answer.kind !== 'failure' || answer.failure !== 'guest_outdated') {
          break
        }
        await delay(100)
      }
      // The current connection cleared the outdated mark.
      assert.deepEqual(answer, { kind: 'failure', failure: 'malformed' })
    },
  )
})
