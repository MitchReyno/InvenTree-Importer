import type { Pool } from 'pg'
import { readTokenFile } from '#/operations/designate-input.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { readLocalWriter } from './local-inventree.ts'
import {
  designateLiveWriter,
  refreshLiveWriter,
  saveDevState,
  startLocalWriter,
  withWriterSetup,
  type DevStateStore,
} from './local-writer.ts'
import { readDevState, type DevState, type LocalDevState, type ReadOnlyDevState } from './state.ts'
import type { DevelopmentTarget } from './target.ts'
import {
  removeLocalRunnerConfig,
  requireDesignatedApp,
  requireUndesignatedApp,
} from './writer-files.ts'

function requiredSetting(env: NodeJS.ProcessEnv, name: string, code: string) {
  const value = env[name]
  if (!value) {
    throw new Error(code)
  }
  return value
}

/** app.json for one writer step, refused when it is no longer the app that setup prepared. */
function stateStore<State extends LocalDevState | ReadOnlyDevState>(
  root: string,
  state: State,
): DevStateStore<State> {
  return {
    read: async () => {
      const current = await readDevState(root)
      if (current.version !== state.version || current.databaseName !== state.databaseName) {
        throw new Error('local_dev_state_changed')
      }
      return current as State
    },
    save: (next) => saveDevState(root, next),
  }
}

/**
 * A writable local start designates the stack and writes its runner's private configuration; a
 * read-only start removes that configuration, so no writer token stays on disk unused.
 */
async function localWriter(
  pool: Pool,
  root: string,
  state: LocalDevState,
  env: NodeJS.ProcessEnv,
  send?: typeof fetch,
) {
  if (env.INTAKE_INVENTREE_WRITABLE !== '1') {
    await removeLocalRunnerConfig(root)
    return
  }
  const publicOrigin = requiredSetting(env, 'INTAKE_ORIGIN', 'public_origin_required')
  const tokens = await readLocalWriter(env)
  registerSecret(tokens.writerToken, 'inventory token')
  registerSecret(tokens.readerToken, 'inventory token')
  await startLocalWriter(
    pool,
    root,
    state.databaseName,
    { ...tokens, publicOrigin, send },
    stateStore(root, state),
  )
}

/** Set only by `pnpm dev:designate`. */
function designating(env: NodeJS.ProcessEnv) {
  return env.INTAKE_DESIGNATE_LABEL !== undefined
}

/** Refuses, before setup prepares anything, a live app that this start or command can't use. */
export async function requireWriterState(
  root: string,
  target: DevelopmentTarget,
  env: NodeJS.ProcessEnv,
) {
  const live = target.kind === 'read-only' && target.live === true
  if (designating(env)) {
    if (!live) {
      throw new Error('live_settings_required')
    }
    await requireUndesignatedApp(root)
  } else if (live) {
    await requireDesignatedApp(root)
  }
}

async function writerToken(env: NodeJS.ProcessEnv) {
  const path = requiredSetting(
    env,
    'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
    'designation_token_file_refused',
  )
  return registerSecret(await readTokenFile(path), 'inventory token')
}

/**
 * A live app's writer step: `pnpm dev:designate` designates its server, a live start writes the
 * runner's private configuration, and a check of its agents leaves no writer token on disk.
 */
async function liveWriter(
  pool: Pool,
  root: string,
  state: ReadOnlyDevState,
  env: NodeJS.ProcessEnv,
  send?: typeof fetch,
) {
  const store = stateStore(root, state)
  if (designating(env)) {
    const input = {
      confirmOrigin: requiredSetting(env, 'INTAKE_DESIGNATE_ORIGIN', 'designation_not_confirmed'),
      label: requiredSetting(env, 'INTAKE_DESIGNATE_LABEL', 'designation_label_invalid'),
      writerToken: await writerToken(env),
      readerToken: registerSecret(
        requiredSetting(env, 'INTAKE_DEV_API_KEY', 'development_read_key_required'),
        'inventory token',
      ),
      send,
    }
    await withWriterSetup(pool, state.databaseName, store, (current) =>
      designateLiveWriter(pool, root, current, input),
    )
    return
  }
  if (env.INTAKE_INVENTREE_WRITABLE !== '1') {
    await removeLocalRunnerConfig(root)
    return
  }
  const input = {
    writerToken: await writerToken(env),
    publicOrigin: requiredSetting(env, 'INTAKE_ORIGIN', 'public_origin_required'),
  }
  await withWriterSetup(pool, state.databaseName, store, (current) =>
    refreshLiveWriter(pool, root, current, input),
  )
}

/** What setup does last for an app that may write to a designated server; any other has none. */
export async function writerSetup(
  pool: Pool,
  root: string,
  state: DevState,
  env: NodeJS.ProcessEnv,
  /** The transport's send seam, for tests. */
  send?: typeof fetch,
) {
  if (state.version === 3) {
    await localWriter(pool, root, state, env, send)
  }
  if (state.version === 2 && state.target.live) {
    await liveWriter(pool, root, state, env, send)
  }
}
