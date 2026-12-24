import { systemClock } from '#/time/clock.ts'
import { useSystemClock, withClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { connect as connectNet } from 'node:net'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { ProviderStatusDto } from '@invimport/contracts'
import { freePort } from '@invimport/test-kit/io'
import { killedGroup, ownedResources, ownedTask, type Own } from '@invimport/test-kit/owned'
import { processingFixture } from '#test/support/processing.ts'
import { laneOffer, rawGuest } from '#test/support/vm-lanes.ts'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { declaredString } from '#test/support/declared-constant.ts'
import { leadSession } from '#test/support/sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { CodexAccount } from './shared-vm/credentials/codex-login.ts'
import {
  claudeStatusReader,
  codexStatusReader,
  startStatusService,
} from './shared-vm/credentials/credential-status.ts'
import { serveProviderStatusRequests } from './providers/provider-status-channel.ts'
import {
  claudeVersionRunner,
  startCommandService,
} from './shared-vm/credentials/credential-command.ts'
import { VersionStore } from './shared-vm/credentials/credential-versions.ts'
import { lastSignInFailures } from './failures/sign-in-failures.service.ts'

useSystemClock()

describe('provider-status', () => {
  const relay = resolve(import.meta.dirname, '../../../tooling/deployment/bridge/relay.mjs')

  // Stands in for Lima and the guest engine: `docker exec` into a management container runs the
  // relay's pump here against that container's test socket; a turn container just waits.
  const FAKE_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
[ "$1" = docker ] || exit 2
if [ "$2" = exec ]; then
  container=$4
  pump=$7
  # The relay also carries the model catalogue and credential command sockets, beside the status one.
  case "$8" in *catalog.sock) exec node -e "$pump" "$STATUS_SOCKETS/$container.catalog.sock" ;; esac
  case "$8" in *command.sock) exec node -e "$pump" "$STATUS_SOCKETS/$container.command.sock" ;; esac
  exec node -e "$pump" "$STATUS_SOCKETS/$container.sock"
fi
exec sleep 600
`

  /** Starts a real relay for one provider and kills its whole process group afterwards. */
  function startRelay(
    own: Own,
    bin: string,
    sockets: string,
    port: number,
    flag: string,
    coordinatorContainer?: string,
    extraEnv: Record<string, string> = {},
  ) {
    const child = spawn(
      process.execPath,
      [
        relay,
        'bench-agent-test',
        String(port),
        '/guest',
        'runner:test',
        ...(coordinatorContainer ? [coordinatorContainer] : []),
      ],
      {
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          PATH: bin + ':' + process.env.PATH,
          STATUS_SOCKETS: sockets,
          [flag]: '1',
          ...extraEnv,
        },
      },
    )
    own(killedGroup(child))
    // Read, or a full pipe would stop the relay.
    child.stderr.resume()
    return child
  }

  test(
    'the deployed two-provider topology reads both statuses before any turn',
    { timeout: 120000 },
    async (t) => {
      const own = ownedResources(t)
      // Short: a Unix socket path is limited to about 100 bytes.
      const root = await mkdtemp('/tmp/status-topology-')
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const bin = join(root, 'bin')
      const sockets = join(root, 'sockets')
      await mkdir(bin)
      await mkdir(sockets)
      await writeFile(join(bin, 'limactl'), FAKE_LIMACTL)
      await chmod(join(bin, 'limactl'), 0o755)

      // The two credential services, as the provisioning scripts start them.
      const tokens = new VersionStore(join(root, 'claude-versions', 'token'))
      // Only the token's save is dated: the status read's time is compared with the real clock.
      const savedAt = { ...systemClock, wallNow: () => new Date('2026-11-23T22:00:00.000Z') }
      await withClock(savedAt, async () => {
        await tokens.setDefault(
          await tokens.createSecret({
            secret: 'sk-ant-oat01-topology-sentinel-token',
            checked: 'provider',
            modelCount: 3,
          }),
        )
      })
      // No sign-in is in use, so Codex reads as signed out with no account process.
      const signins = new VersionStore(join(root, 'codex-versions', 'signin'))
      const account = new CodexAccount(signins, () => ({
        initialize: async () => {},
        close: async () => {},
        connected: async () => false,
        request: async () => ({}),
      }))
      const guestPair = join(root, 'bench-guest')
      for (const [provider, read] of [
        ['claude', claudeStatusReader(tokens)],
        ['codex', codexStatusReader(account, signins)],
      ] as const) {
        const server = await startStatusService(
          provider,
          read,
          guestPair,
          join(sockets, `bench-${provider}-management.sock`),
        )
        assert.ok(server)
        own(async () => {
          server.close()
        })
      }

      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      own(async () => {
        bridge.close()
      })
      const worker = serveProviderStatusRequests(
        fixture.runner.pool,
        fixture.config,
        bridge.providerStatus,
      )
      // Released before the fixture, whose cleanup waits for the worker's connection.
      own(() => worker.close())
      startRelay(own, bin, sockets, port, 'INTAKE_VM_CLAUDE_SUBSCRIPTION')
      startRelay(own, bin, sockets, port, 'INTAKE_VM_CODEX_SUBSCRIPTION')

      let status: ProviderStatusDto | undefined
      for (let i = 0; i < 60; i++) {
        const response = await fixture.http('/agents/provider-status')
        status = response.value as ProviderStatusDto
        if (status.claude.state !== 'unknown' && status.codex.state !== 'unknown') {
          break
        }
        // The route reuses a read for 5 s; the relays connect within a few seconds.
        await delay(1000)
      }
      assert.ok(status?.claude.state === 'saved' && status.codex.state === 'signed_out')
      assert.deepEqual(status.claude, {
        state: 'saved',
        saved_at: '2026-11-23T22:00:00.000Z',
        checked_at: status.claude.checked_at,
        last_sign_in_failure: null,
      })
      assert.deepEqual(status.codex, {
        state: 'signed_out',
        checked_at: status.codex.checked_at,
        refreshing: false,
        last_sign_in_failure: null,
      })
      // Both were read for this request, on the server's clock.
      for (const checkedAt of [status.claude.checked_at, status.codex.checked_at]) {
        assert.ok(Math.abs(Date.parse(checkedAt) - Date.parse(status.read_at)) < 2000)
      }
      assert.ok(!JSON.stringify(status).includes('sentinel'))
    },
  )

  test(
    "a credential command crosses the relay's own command connection and holds the token",
    { timeout: 120000 },
    async (t) => {
      // Short: a Unix socket path is limited to about 100 bytes.
      const root = await mkdtemp('/tmp/command-relay-')
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const bin = join(root, 'bin')
      const sockets = join(root, 'sockets')
      await mkdir(bin)
      await mkdir(sockets)
      await writeFile(join(bin, 'limactl'), FAKE_LIMACTL)
      await chmod(join(bin, 'limactl'), 0o755)
      const versions = new VersionStore(join(root, 'claude-versions', 'token'))
      const server = await startCommandService(
        'claude',
        claudeVersionRunner({
          store: versions,
          check: async () => ({ outcome: 'accepted', modelCount: 1, pages: [] }),
          keeper: { retire: async () => 'retired', release: async () => {} },
        }),
        join(root, 'bench-guest'),
        join(sockets, 'bench-claude-management.command.sock'),
      )
      assert.ok(server)
      testCleanup(t).after(() => server.close())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      testCleanup(t).after(() => bridge.close())
      startRelay(
        (release) => testCleanup(t).after(release),
        bin,
        sockets,
        port,
        'INTAKE_VM_CLAUDE_SUBSCRIPTION',
      )

      // Until the relay's command connection is up.
      let listed: Awaited<ReturnType<typeof bridge.credentialCommand>> | undefined
      for (let i = 0; i < 60; i++) {
        listed = await bridge.credentialCommand(
          { provider: 'claude', action: 'list', kind: 'token' },
          2000,
        )
        if (listed.outcome === 'versions') {
          break
        }
        await delay(500)
      }
      assert.ok(listed?.outcome === 'versions', JSON.stringify(listed))
      const token = 'sk-ant-oat01-relay-command-sentinel'
      const held = await bridge.credentialCommand(
        {
          provider: 'claude',
          action: 'check',
          kind: 'token',
          token,
          owner_id: '11111111-1111-4111-8111-111111111111',
        },
        5000,
      )
      assert.ok(held.outcome === 'held' && 'version_id' in held, JSON.stringify(held))
      // The token is kept as a held version, and nothing is put in use.
      assert.strictEqual(
        await readFile(join(versions.path(held.version_id), 'secret'), 'utf8'),
        token,
      )
      assert.strictEqual((await versions.list()).default, null)
    },
  )

  test(
    'a VM turn the provider refused sign-in for, through the real session runner, is the last-session line',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await mkdtemp(join(tmpdir(), 'status-refusal-'))
      own(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
      own(() => fixture.dispose())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
        protectedHosts: [],
      })
      own(async () => {
        bridge.close()
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await leadSession(fixture, capture, {
        state: 'queued',
        profile: {
          id: 'shared-vm-agent/4',
          agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
          settingsRevision: '1',
        },
      })
      const offered = await laneOffer(t, { port, root }, 'claude')
      const session = ownedTask(own, (signal) =>
        runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: { 'shared-vm-agent/4': bridge.driver },
          },
          attempt,
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        ),
      )
      const started = await offered.started
      own(async () => {
        started.socket.destroy()
      })
      const frames = await rawGuest(started, { providerStatus: true })
      await frames.read()
      await frames.send({
        provider: { providerSessionId: 'fixture-session', actualModel: 'haiku' },
      })
      assert.strictEqual((await frames.read()).ok, true)
      await frames.send({
        failure: 'agent_login_required',
        provider_error: { kind: 'authentication_failed', result: null, http_status: 401 },
      })
      // Login required waits for the operator; its diagnostic keeps the provider's refusal.
      assert.strictEqual(await session, 'waiting_for_login')
      const lines = await lastSignInFailures(fixture.api.pool, fixture.config)
      assert.strictEqual(lines.claude?.attempt_id, attempt)
      assert.strictEqual(lines.codex, null)
    },
  )

  // The first pump exits right after reporting ready, the second never reports it and ignores
  // SIGTERM; later ones work.
  const FLAKY_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
[ "$1" = docker ] || exit 2
if [ "$2" = exec ]; then
  # Only the status pumps are counted; the catalogue and command sockets have no service here.
  case "$8" in *catalog.sock|*command.sock) exit 1 ;; esac
  count=$(cat "$STATUS_SOCKETS/count" 2>/dev/null || echo 0)
  count=$((count + 1))
  echo "$count" > "$STATUS_SOCKETS/count"
  if [ "$count" = 1 ]; then
    echo ready >&2
    exit 0
  fi
  # Never reports ready and ignores SIGTERM, so stopping it takes SIGKILL.
  [ "$count" = 2 ] && exec node -e "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" "$STATUS_SOCKETS/stubborn.pid"
  exec node -e "$7" "$STATUS_SOCKETS/$4.sock"
fi
exec sleep 600
`

  test(
    'a status pump that fails after starting, or never starts, is retried while the relay runs',
    { timeout: 120000 },
    async (t) => {
      const root = await mkdtemp('/tmp/status-retry-')
      testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
      await pairedCertificates(root)
      const bin = join(root, 'bin')
      const sockets = join(root, 'sockets')
      await mkdir(bin)
      await mkdir(sockets)
      await writeFile(join(bin, 'limactl'), FLAKY_LIMACTL)
      await chmod(join(bin, 'limactl'), 0o755)
      const server = await startStatusService(
        'claude',
        claudeStatusReader(new VersionStore(join(root, 'claude-versions', 'token'))),
        join(root, 'bench-guest'),
        join(sockets, 'bench-claude-management.sock'),
      )
      assert.ok(server)
      testCleanup(t).after(() => server.close())
      const port = await freePort()
      const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
      testCleanup(t).after(() => bridge.close())
      const relayed = startRelay(
        (release) => testCleanup(t).after(release),
        bin,
        sockets,
        port,
        'INTAKE_VM_CLAUDE_SUBSCRIPTION',
      )
      let exited = false
      relayed.once('exit', () => {
        exited = true
      })
      let state = 'unknown'
      for (let i = 0; i < 90 && state === 'unknown'; i++) {
        state = (await bridge.providerStatus()).claude.state
        if (state === 'unknown') {
          await delay(1000)
        }
      }
      assert.strictEqual(state, 'not_saved')
      assert.strictEqual(exited, false)
      const stubborn = Number(await readFile(join(sockets, 'stubborn.pid'), 'utf8'))
      expect(() => process.kill(stubborn, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
    },
  )

  // A containerized coordinator whose pump never reports ready: each attempt records its pid. With
  // HOLD_FIRST_LANE the first one, the turn loop's, comes up and stays, so only the status loop retries.
  const STUCK_DOCKER = `#!/bin/sh
if [ -n "$HOLD_FIRST_LANE" ] && mkdir "$STATUS_SOCKETS/first-lane" 2>/dev/null; then
  echo ready >&2
  exec sleep 600
fi
echo $$ > "$STATUS_SOCKETS/coordinator-pump.$$"
exec sleep 600
`

  for (const [loop, env] of [
    ['turn', { INTAKE_VM_STATUS_FORWARDING: '0' }],
    ['status', { HOLD_FIRST_LANE: '1' }],
  ] as const) {
    test(
      `a coordinator pump that never starts is stopped and replaced by the ${loop} loop`,
      { timeout: 60000 },
      async (t) => {
        const root = await mkdtemp('/tmp/status-stuck-')
        testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
        await pairedCertificates(root)
        const bin = join(root, 'bin')
        const sockets = join(root, 'sockets')
        await mkdir(bin)
        await mkdir(sockets)
        await writeFile(join(bin, 'limactl'), FAKE_LIMACTL)
        await writeFile(join(bin, 'docker'), STUCK_DOCKER)
        await chmod(join(bin, 'limactl'), 0o755)
        await chmod(join(bin, 'docker'), 0o755)
        const server = await startStatusService(
          'claude',
          claudeStatusReader(new VersionStore(join(root, 'claude-versions', 'token'))),
          join(root, 'bench-guest'),
          join(sockets, 'bench-claude-management.sock'),
        )
        assert.ok(server)
        testCleanup(t).after(() => server.close())
        const relayed = startRelay(
          (release) => testCleanup(t).after(release),
          bin,
          sockets,
          await freePort(),
          'INTAKE_VM_CLAUDE_SUBSCRIPTION',
          'coordinator',
          env,
        )

        let logged = ''
        relayed.stderr.on('data', (bytes: Buffer) => (logged += bytes.toString()))

        const pumps = async () => {
          const names = (await readdir(sockets)).filter((name) =>
            name.startsWith('coordinator-pump.'),
          )
          return names.map((name) => Number(name.slice('coordinator-pump.'.length)))
        }
        const alive = (pid: number) => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        }
        let started: number[] = []
        for (let i = 0; i < 40 && started.length < 2; i++) {
          await delay(1000)
          started = await pumps()
        }
        assert.ok(started.length >= 2, `the ${loop} loop retried`)
        await delay(500)
        assert.strictEqual(started.filter(alive).length, 1, 'only the current attempt remains')
        assert.match(logged, /"relay_peer_start_failed","peer":"coordinator","reason":"timeout"/)
      },
    )
  }

  const docker = (args: string[], input?: string) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.once('close', (code) => resolve({ code, stdout, stderr }))
      child.stdin.end(input ?? '')
    })

  // Listens where the credential service does, and echoes what it is sent.
  const ECHO_SERVICE = `
  const { mkdirSync } = require('node:fs')
  mkdirSync('/tmp/bench-status', { recursive: true, mode: 0o700 })
  require('node:net')
    .createServer((socket) => socket.on('data', (data) => socket.end('echo:' + data)))
    .listen('/tmp/bench-status/status.sock', () => console.log('listening'))
`
  const PROBE = `
  require('node:net')
    .connect(process.argv[1])
    .on('connect', () => console.log('connected'))
    .on('error', (error) => console.log('refused ' + error.code))
`

  test(
    "the status socket is reachable through the relay's docker exec only, not from another container or the host",
    {
      timeout: 120000,
      // Any Node image works; the process tier already builds this one.
      skip: !process.env
        .INTAKE_MEDIA_DECODER_IMAGE /* 'Set INTAKE_MEDIA_DECODER_IMAGE to the explicitly built owned image' */,
    },
    async (t) => {
      const image = process.env.INTAKE_MEDIA_DECODER_IMAGE!
      const pump = await declaredString(relay, 'statusPump')
      const socketPath = await declaredString(relay, 'statusSocket')
      const name = 'bench-status-isolation-' + randomUUID()
      const container = [
        '--network=none',
        '--read-only',
        '--tmpfs=/tmp',
        '--cap-drop=ALL',
        '--user=1000:1000',
      ]
      const started = await docker([
        'run',
        '-d',
        '--rm',
        '--name',
        name,
        ...container,
        '--entrypoint',
        'node',
        image,
        '-e',
        ECHO_SERVICE,
      ])
      assert.strictEqual(started.code, 0, started.stderr)
      testCleanup(t).after(() => docker(['rm', '-f', name]))
      for (let i = 0; i < 50; i++) {
        if ((await docker(['logs', name])).stdout.includes('listening')) {
          break
        }
        await delay(100)
      }

      // The relay's pump, run in the service's container, reaches it.
      const relayed = await docker(['exec', '-i', name, 'node', '-e', pump, socketPath], 'ping')
      assert.strictEqual(relayed.stderr.trim(), 'ready')
      assert.strictEqual(relayed.stdout, 'echo:ping')

      // Another container on the same engine, and this host, have no such socket.
      const other = await docker([
        'run',
        '--rm',
        ...container,
        '--entrypoint',
        'node',
        image,
        '-e',
        PROBE,
        socketPath,
      ])
      assert.strictEqual(other.stdout.trim(), 'refused ENOENT')
      const host = await new Promise<string>((resolve) => {
        const socket = connectNet(socketPath)
        socket.once('connect', () => {
          socket.destroy()
          resolve('connected')
        })
        socket.once('error', (error: NodeJS.ErrnoException) => resolve('refused ' + error.code))
      })
      assert.strictEqual(host, 'refused ENOENT')
    },
  )
})
