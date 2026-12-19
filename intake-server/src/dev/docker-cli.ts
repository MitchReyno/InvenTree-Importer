import { execFileSync, spawnSync } from 'node:child_process'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'

// Erasable TypeScript only: the .cjs dev scripts load this module through Node's type stripping.

/** Docker on PATH, through DOCKER_BIN, or Docker.app by bundle ID; never a developer path. */
export async function dockerPath(env: Record<string, string | undefined> = process.env) {
  if (env.DOCKER_BIN) {
    return env.DOCKER_BIN
  }
  const found = spawnSync('which', ['docker'], { encoding: 'utf8' })
  if (found.status === 0) {
    return found.stdout.trim()
  }
  const applications = spawnSync('mdfind', ['kMDItemCFBundleIdentifier == "com.docker.docker"'], {
    encoding: 'utf8',
  })
  for (const app of (applications.stdout ?? '').trim().split('\n').filter(Boolean)) {
    const candidate = resolve(app, 'Contents/Resources/bin/docker')
    try {
      await access(candidate)
      return candidate
    } catch {
      /* next bundle */
    }
  }
  throw new Error('docker_not_found_set_DOCKER_BIN')
}

/** Parses `docker ... --format json` output, one JSON object per line. */
export function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** The engine is not accepting connections. Parents that already printed the sentence set `explained`. */
export const DOCKER_NOT_RUNNING = 'docker_not_running'

export const DOCKER_NOT_RUNNING_MESSAGE = 'Docker is not running. Start Docker and try again.'

/**
 * Exit status once that sentence is already on stderr, so a parent does not print a second failure.
 * Distinct from a generic exit 1, which still means an unexplained setup failure.
 */
export const DOCKER_NOT_RUNNING_STATUS = 78

export class DockerNotRunningError extends Error {
  readonly explained: boolean

  constructor(explained = false) {
    super(DOCKER_NOT_RUNNING)
    this.name = 'DockerNotRunningError'
    this.explained = explained
  }
}

export function dockerNotRunning(explained = false): DockerNotRunningError {
  return new DockerNotRunningError(explained)
}

export function isDockerNotRunning(error: unknown): error is DockerNotRunningError {
  return error instanceof Error && error.message === DOCKER_NOT_RUNNING
}

/**
 * Docker's own wording when no engine is accepting connections.
 * A permission failure names the socket too, and stays a different error.
 */
export function dockerDaemonDown(stderr: string): boolean {
  const text = stderr.toLowerCase()
  if (text.includes('permission denied')) {
    return false
  }
  if (text.includes('cannot connect to the docker daemon')) {
    return true
  }
  if (text.includes('is the docker daemon running')) {
    return true
  }
  if (text.includes('daemon is not running')) {
    return true
  }
  return text.includes('failed to connect to the docker api') && text.includes('daemon is running')
}

function commandOutput(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return ''
  }
  const stderr = 'stderr' in error ? error.stderr : undefined
  if (typeof stderr === 'string') {
    return stderr
  }
  if (stderr instanceof Buffer) {
    return stderr.toString('utf8')
  }
  return error instanceof Error ? error.message : ''
}

/**
 * Confirms the engine answers. Any other `docker info` failure is left to the command that needs
 * Docker, so a permission or client error is not reported as a stopped engine.
 */
export function requireDockerDaemon(
  docker: string,
  env: Record<string, string | undefined> = process.env,
): void {
  const result = spawnSync(docker, ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) {
    throw result.error
  }
  if (result.status === 0) {
    return
  }
  if (dockerDaemonDown(result.stderr ?? '')) {
    throw dockerNotRunning(false)
  }
}

/** Label string from `docker volume ls --format json`, e.g. "a=b,c=d". */
export function labels(value: unknown): Record<string, string> {
  if (value && typeof value === 'object') {
    return value as Record<string, string>
  }
  return Object.fromEntries(
    String(value ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf('=')
        return index < 0 ? [pair, ''] : [pair.slice(0, index), pair.slice(index + 1)]
      }),
  )
}

export function runner(docker: string, env: Record<string, string | undefined> = process.env) {
  return (...args: string[]) => {
    try {
      return execFileSync(docker, args, {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      })
    } catch (error) {
      if (dockerDaemonDown(commandOutput(error))) {
        throw dockerNotRunning(false)
      }
      throw error
    }
  }
}
