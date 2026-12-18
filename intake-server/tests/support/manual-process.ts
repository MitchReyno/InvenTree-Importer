import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { freePort, until } from '@invimport/test-kit/io'
import { stoppable, type Own } from '@invimport/test-kit/owned'
import { grantProcessing } from '#/processing/grants.ts'
import { manualFixture } from './manual.ts'

export async function manualProcess(
  port?: number,
  options: { media?: boolean; effects?: boolean; records?: boolean; retainedIpv6?: boolean } = {},
  /**
   * Registers each allocation, children included, as it is made; see `manualFixture`. A child's
   * release sends SIGTERM, then SIGKILL after `childGraceMs`, so its wait is bounded.
   */
  own?: Own,
  childGraceMs?: number,
) {
  const fixture = await manualFixture(options, own)
  // main.ts always configures a Processing profile, so its web role needs Processing's grants, as
  // every real setup provisions them; preparation's Match gate reads the batch's lead attempt.
  await grantProcessing(fixture.db.pool, fixture.api.name)
  await fixture.stop()
  fixture.config.origin = `http://127.0.0.1:${port ?? (await freePort())}`
  let web: ChildProcess | undefined
  let runner: ChildProcess | undefined
  let webDiagnostic = ''
  let webStderr = ''
  const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }
  async function reap(child: ChildProcess | undefined, signal: NodeJS.Signals = 'SIGTERM') {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return
    }
    const exited = once(child, 'exit')
    child.kill(signal)
    await exited
  }
  async function startWeb(extraEnv: NodeJS.ProcessEnv = {}) {
    webDiagnostic = ''
    webStderr = ''
    web = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: {
        ...baseEnv,
        // The bridge route keeps the pipeline that starts stage sessions without Match.
        INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
        INTAKE_SYNTHETIC_ROUTE: 'bridge',
        INTAKE_ORIGIN: fixture.config.origin,
        INTAKE_DATABASE_URL: fixture.api.url,
        INTAKE_ACTOR_ID: fixture.identity.actor,
        INTAKE_TARGET_ID: fixture.identity.target,
        INTAKE_TARGET_CONTEXT_ID: fixture.identity.context,
        INTAKE_CREDENTIAL_REF: 'owned_manual_fixture',
        INTAKE_DEV_API_KEY: 'owned-fake-token',
        INTAKE_READ_ORIGIN: fixture.config.readOrigin,
        INTAKE_DEPLOYMENT_ID: fixture.runnerConfig.deploymentId,
        ...(fixture.runnerConfig.mediaBlobRoot
          ? { INTAKE_BLOB_ROOT: fixture.runnerConfig.mediaBlobRoot }
          : {}),
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    own?.(stoppable(web, childGraceMs))
    web.stderr!.on('data', (bytes) => {
      if (webDiagnostic.length < 8192) webDiagnostic += bytes.toString()
      webStderr += bytes.toString()
    })
    // Only the child's own marker says it holds the port; before it, another listener could answer.
    let bound = false
    let stdoutTail = ''
    web.stdout!.on('data', (bytes) => {
      stdoutTail = (stdoutTail + bytes.toString()).slice(-256)
      bound ||= stdoutTail.includes('"event":"web_ready"')
    })
    await until(
      'web health',
      async () => {
        if (web!.exitCode !== null || web!.signalCode !== null) {
          throw new Error('manual_web_failed')
        }
        if (!bound) {
          return false
        }
        try {
          return (await fetch(`${fixture.config.origin}/api/v1/health`)).ok
        } catch {
          return false
        }
      },
      (value) => value,
    )
    await fixture.authenticate()
  }
  async function startRunner(configPath = fixture.runnerConfigPath) {
    runner = spawn(process.execPath, ['--import', 'tsx', 'src/review/runner/runner-main.ts'], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...baseEnv, INTAKE_RUNNER_CONFIG: configPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    own?.(stoppable(runner, childGraceMs))
    let ready = false
    runner.stdout!.on('data', (bytes) => {
      if (bytes.toString().includes('manual runner ready')) {
        ready = true
      }
    })
    let diagnostic = ''
    runner.stderr!.on('data', (bytes) => {
      diagnostic += bytes.toString()
    })
    await until(
      'runner ready',
      async () => {
        if (runner!.exitCode !== null) {
          // Retain synthetic-only diagnostics locally for a failing qualification, never config content.
          throw new Error(`manual_runner_failed:${diagnostic}`)
        }
        return ready
      },
      (value) => value,
    )
  }
  return {
    ...fixture,
    get fake() {
      return fixture.fake
    },
    startWeb,
    startRunner,
    stopWeb: () => reap(web),
    stopRunner: () => reap(runner),
    get webDiagnostic() {
      return webDiagnostic
    },
    /** Everything the web process has written to stderr since it last started. */
    get webStderr() {
      return webStderr
    },
    get webChild() {
      return web
    },
    get runnerChild() {
      return runner
    },
    async dispose() {
      if (own) {
        throw new Error('manual_fixture_released_by_owner')
      }
      await reap(web)
      await reap(runner)
      await fixture.dispose()
    },
  }
}
