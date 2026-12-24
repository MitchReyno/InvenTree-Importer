import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { freePort } from '@invimport/test-kit/io'
import { FIXTURES } from '#test/support/paths.ts'
import { nativeTurn } from './turns/native-turn.ts'
import { startGuestProvider } from './provider-proxy.ts'
import { openToolWorker, runToolWorker } from './turns/worker-turn.ts'
import { isolatedToolTurnAt } from './tool-client.ts'
import {
  laneContext,
  laneManifest,
  laneTurn,
  laneWorld,
  realGuest,
} from '#test/support/vm-lanes.ts'

useSystemClock()

describe('shared-vm-lanes', () => {
  const V1 = '11111111111111111111111111111111'

  /** What a driver call settled with: undefined when the turn ended done. */
  function settledWith(running: Promise<void>) {
    return running.then(
      () => undefined,
      (error: unknown) => error,
    )
  }

  for (const provider of ['claude', 'codex'] as const) {
    for (const profile of ['plain', 'tools'] as const) {
      test(
        provider + ' admitted key turn reaches its provider through the ' + profile + ' listener',
        async (t) => {
          const world = await laneWorld(t, {}, { startedIdleMs: 10000 })
          const root = world.root
          const turn = laneContext(laneManifest(provider, profile, 'api_key'), {
            credentialVersion: V1,
          })
          const port = await freePort()
          const sessions =
            profile === 'tools' ? join(root, 'home/node/sessions') : world.sessionsRoot
          const cwd = join(sessions, turn.value.identity.lineage)
          for (const path of ['run/turn', 'run/api-key', 'run/egress', 'home/node/.claude'])
            await mkdir(join(root, path), { recursive: true })
          await mkdir(cwd, { recursive: true, mode: 0o700 })
          await writeFile(
            join(cwd, 'fake-session.json'),
            JSON.stringify({
              mode: 'resume-only',
              tools: ['status'],
              toolProfile: profile === 'tools',
              proxyPort: port,
              connectProvider: true,
            }),
          )
          await writeFile(join(root, 'run/api-key/secret'), 'fixture-worker', { mode: 0o600 })
          const executable = join(root, 'provider.cjs')
          await writeFile(
            executable,
            '#!/usr/bin/env node\n' + (await readFile(join(FIXTURES, 'session-agent.cjs'), 'utf8')),
            { mode: 0o700 },
          )
          const name =
            provider === 'claude' ? 'INTAKE_CLAUDE_EXECUTABLE' : 'INTAKE_CODEX_EXECUTABLE'
          for (const [key, value] of [
            [name, executable],
            ['INTAKE_VM_API_KEY_PROVIDER', provider],
          ]) {
            const previous = process.env[key]
            process.env[key] = value
            testCleanup(t).after(() => {
              if (previous === undefined) delete process.env[key]
              else process.env[key] = previous
            })
          }
          world.keeper.versions.add(V1)
          await world.offer(provider === 'claude' ? 'claude-key' : 'codex-key', profile)
          const running = settledWith(
            world.bridge.driver(
              { ...laneTurn, tools: ['status'], nextDelivery: async () => undefined },
              turn.value,
            ),
          )
          const started = await world.started()
          assert.strictEqual(started.binding.version_id, V1)
          const deployment = join(import.meta.dirname, '../../../../tooling/deployment')
          const policy = join(root, 'policy-' + started.binding.run_id + '.json')
          if (profile === 'plain') {
            const specs = await import(join(deployment, 'keeper/container-specs.mjs'))
            await writeFile(policy, JSON.stringify(specs.plainKeyPolicy(started.binding.route)))
          }
          // On tool profiles only the paired supervisor publishes this file.
          const sidecar = spawn(
            'python3',
            ['-B', join(deployment, 'tests/dispatch/controlled-egress.py'), root, policy],
            {
              env: { PATH: process.env.PATH, INTAKE_VM_API_KEY_PROVIDER: provider },
              stdio: ['ignore', 'pipe', 'inherit'],
            },
          )
          const closed = once(sidecar, 'close')
          testCleanup(t).after(async () => {
            sidecar.kill()
            await closed
          })
          const ready = await Promise.race([once(sidecar.stdout, 'data'), closed])
          assert.strictEqual(String(ready[0]).trim(), 'ready')
          if (profile === 'plain') {
            const { proxy } = await startGuestProvider(process.env, {
              port,
              egressRoot: join(root, 'run/egress'),
            })
            assert.ok(proxy)
            testCleanup(t).after(() => proxy.close())
            await realGuest(world, started, (context, opening, request, tools, evidence) =>
              nativeTurn(context, opening, request, tools, evidence, root, port),
            )
          } else {
            for (const [name, value] of Object.entries({
              INTAKE_VM_LANE_SELECTOR: started.binding.selector,
              INTAKE_VM_CREDENTIAL_VERSION: started.binding.version_id!,
              INTAKE_VM_CREDENTIAL_MISSING: '0',
              INTAKE_VM_RUN_ID: started.binding.run_id,
            })) {
              const previous = process.env[name]
              process.env[name] = value
              testCleanup(t).after(() => {
                if (previous === undefined) delete process.env[name]
                else process.env[name] = previous
              })
            }
            const worker = await openToolWorker(root, port)
            testCleanup(t).after(() => {
              worker.server.close()
              worker.proxy.close()
            })
            await Promise.all([
              runToolWorker(worker),
              realGuest(
                world,
                started,
                isolatedToolTurnAt(join(root, 'run/turn/worker.sock'), worker.credential),
              ),
            ])
          }
          assert.strictEqual(await running, undefined)
          assert.strictEqual(
            await readFile(join(root, 'resolved'), 'utf8'),
            provider === 'codex' ? 'api.openai.com.' : 'api.anthropic.com.',
          )
        },
      )
    }
  }
})
