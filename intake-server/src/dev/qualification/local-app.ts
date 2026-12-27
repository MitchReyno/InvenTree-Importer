import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectionStatusDto } from '@invimport/contracts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { LOCAL_STATE_FILE } from '../local-inventree.ts'
import { readPrivateFile, stateDirectory } from '../pg-identity.ts'
import { localRunnerConfigPath, readDevState } from '../state.ts'

/** The running `pnpm dev`, once it is known to write to the local InvenTree. */
export interface LocalApp {
  origin: string
  /** The apply runner, whose child the crash check stops. */
  runnerPid: number
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost'])

/**
 * Reads the app's private state, asking nothing of anything, and refuses any app that isn't the
 * local development stack made writable on `/5`.
 */
export async function requireLocalApp(root: string): Promise<LocalApp> {
  const state = await readDevState(root).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT'
      ? new Error('qualification_needs_a_running_writable_app', { cause: error })
      : error
  })
  if (state.version !== 3 || state.target.origin !== LOCAL_DESIGNATED_ORIGIN) {
    throw new Error('qualification_refused_not_the_local_stack')
  }
  if (!state.writer) {
    throw new Error('qualification_refused_app_is_read_only')
  }
  const runner = await privateJson<{ profile?: { origin?: unknown; capability?: unknown } }>(
    localRunnerConfigPath(root),
  )
  if (runner?.profile?.origin !== LOCAL_DESIGNATED_ORIGIN) {
    throw new Error('qualification_refused_not_the_local_stack')
  }
  if (runner.profile.capability !== DESIGNATED_FIFTH_EFFECTS_CAPABILITY) {
    throw new Error('qualification_refused_not_on_the_fifth_effects_version')
  }
  const running = await runningApp(root)
  const apply = running?.children?.find((child) => child.name === 'apply')
  if (!running?.origin || !apply?.pid) {
    throw new Error('qualification_needs_a_running_writable_app')
  }
  const { protocol, hostname, origin } = new URL(running.origin)
  if (protocol !== 'http:' || !LOOPBACK.has(hostname)) {
    throw new Error('qualification_refused_app_is_not_local')
  }
  return { origin, runnerPid: apply.pid }
}

interface Running {
  origin?: string
  children?: { name: string; pid: number }[]
}

async function runningApp(root: string): Promise<Running | undefined> {
  try {
    return JSON.parse(await readFile(join(root, 'running.json'), 'utf8')) as Running
  } catch {
    return undefined
  }
}

async function privateJson<T>(path: string): Promise<T | undefined> {
  const text = await readPrivateFile(path)
  return text === undefined ? undefined : (JSON.parse(text) as T)
}

/** The running app says itself that its approvals write to the local InvenTree. */
export function requireLocalWrites({ target }: ConnectionStatusDto) {
  if (target.writes !== 'local_inventree') {
    throw new Error('qualification_refused_not_the_local_stack')
  }
  if (target.state !== 'reachable') {
    throw new Error('qualification_needs_a_reachable_inventree')
  }
}

export interface LocalCredentials {
  reader: string
  writer: string
  adminPassword: string
}

/** The local stack's own credentials, from the private file its command keeps. */
export async function localCredentials(
  env: Record<string, string | undefined> = process.env,
): Promise<LocalCredentials> {
  const state = await privateJson<{
    tokens?: { reader?: unknown; writer?: unknown } | null
    admin_password?: unknown
  }>(join(stateDirectory(env), LOCAL_STATE_FILE))
  const values = [state?.tokens?.reader, state?.tokens?.writer, state?.admin_password]
  if (!values.every((value) => typeof value === 'string' && value !== '')) {
    throw new Error('local_inventree_not_ready')
  }
  const [reader, writer, adminPassword] = values as string[]
  return { reader: reader!, writer: writer!, adminPassword: adminPassword! }
}
