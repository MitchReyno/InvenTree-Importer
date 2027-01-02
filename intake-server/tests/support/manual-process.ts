import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { freePort, until } from '@invimport/test-kit/io'
import { settlesWithin, stoppable, type Own } from '@invimport/test-kit/owned'
import { grantProcessing } from '#/processing/grants.ts'
import { FAKE_READER_TOKEN } from '#/dev/fake-tokens.ts'
import { manualFixture } from './manual.ts'

const PARENT_WATCH = fileURLToPath(new URL('../fixtures/e2e-parent-watch.cjs', import.meta.url))
const SERVER_ROOT = fileURLToPath(new URL('../../', import.meta.url))

export async function manualProcess(
  port?: number,
  options: {
    media?: boolean
    /**
     * Runs `src/main.ts` itself. The default entry has no Match step, because a lot otherwise
     * needs a settled Match outcome and confirmed photos before it can be prepared.
     */
    withMatch?: boolean
    /**
     * Starts the web and runner children in their own process groups, watching this process, so a
     * group signal aimed at the fixture does not reach them. The end-to-end fixture uses this
     * because Playwright stops it with a signal to its process group.
     */
    separateGroup?: boolean
  } = {},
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
  let runnerStderr = ''
  const separateGroup = options.separateGroup === true
  const baseEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    ...(separateGroup ? { E2E_FIXTURE_PID: String(process.pid) } : {}),
  }
  const nodeArgs = (script: string) =>
    separateGroup
      ? ['--import', 'tsx', '--import', PARENT_WATCH, script]
      : ['--import', 'tsx', script]

  function signalChild(child: ChildProcess, signal: NodeJS.Signals) {
    if (child.pid === undefined) {
      return
    }
    if (!separateGroup) {
      child.kill(signal)
      return
    }
    try {
      process.kill(-child.pid, signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }

  function stopChild(child: ChildProcess, graceMs = childGraceMs) {
    if (!separateGroup) {
      return stoppable(child, graceMs)
    }
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      child.on('error', () => {
        if (child.pid === undefined) {
          resolve()
        }
      })
    })
    const wait = graceMs ?? 15_000
    return async () => {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
        return
      }
      signalChild(child, 'SIGTERM')
      if (await settlesWithin(exited, wait)) {
        return
      }
      signalChild(child, 'SIGKILL')
      if (!(await settlesWithin(exited, wait))) {
        throw new Error(`child_not_reaped:${child.pid}`)
      }
    }
  }

  async function reap(child: ChildProcess | undefined, signal: NodeJS.Signals = 'SIGTERM') {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return
    }
    const exited = once(child, 'exit')
    signalChild(child, signal)
    await exited
  }
  async function startWeb(extraEnv: NodeJS.ProcessEnv = {}) {
    webDiagnostic = ''
    webStderr = ''
    web = spawn(
      process.execPath,
      nodeArgs(options.withMatch ? 'src/main.ts' : 'tests/fixtures/web-without-match.ts'),
      {
        cwd: SERVER_ROOT,
        env: {
          ...baseEnv,
          INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
          INTAKE_ORIGIN: fixture.config.origin,
          INTAKE_DATABASE_URL: fixture.api.url,
          INTAKE_ACTOR_ID: fixture.identity.actor,
          INTAKE_TARGET_ID: fixture.identity.target,
          INTAKE_TARGET_CONTEXT_ID: fixture.identity.context,
          INTAKE_CREDENTIAL_REF: 'owned_manual_fixture',
          INTAKE_DEV_API_KEY: FAKE_READER_TOKEN,
          INTAKE_READ_ORIGIN: fixture.config.readOrigin,
          INTAKE_DEPLOYMENT_ID: fixture.runnerConfig.deploymentId,
          ...(fixture.runnerConfig.mediaBlobRoot
            ? { INTAKE_BLOB_ROOT: fixture.runnerConfig.mediaBlobRoot }
            : {}),
          ...extraEnv,
        },
        detached: separateGroup,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    own?.(stopChild(web, childGraceMs))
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
          // TODO(#1491): leaves out the process's own error, so a failed start isn't explained.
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
    runner = spawn(process.execPath, nodeArgs('src/review/runner/runner-main.ts'), {
      cwd: SERVER_ROOT,
      env: { ...baseEnv, INTAKE_RUNNER_CONFIG: configPath },
      detached: separateGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    own?.(stopChild(runner, childGraceMs))
    let ready = false
    runner.stdout!.on('data', (bytes) => {
      if (bytes.toString().includes('manual runner ready')) {
        ready = true
      }
    })
    runnerStderr = ''
    runner.stderr!.on('data', (bytes) => {
      runnerStderr += bytes.toString()
    })
    await until(
      'runner ready',
      async () => {
        if (runner!.exitCode !== null) {
          // Retain synthetic-only diagnostics locally for a failing qualification, never config content.
          throw new Error(`manual_runner_failed:${runnerStderr}`)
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
    /** The same for the runner last started. */
    get runnerStderr() {
      return runnerStderr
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
