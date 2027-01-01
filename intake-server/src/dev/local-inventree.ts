import { join } from 'node:path'
import { readPrivateFile, stateDirectory } from './pg-identity.ts'

// Erasable TypeScript only: the dev supervisor loads this module through Node's type stripping.

/** The file `pnpm dev:inventree up` keeps for the local InvenTree instance. */
export const LOCAL_STATE_FILE = 'inventree-dev.json'
const TOKEN = /^inv-2-([a-f0-9]{20})\.([a-f0-9]{40})-\d{8}$/

/** The instance ID that scopes app state, and the read-only token the app reads with. */
export async function readLocalInventree(
  env: Record<string, string | undefined> = process.env,
): Promise<{ instanceId: string; readToken: string }> {
  const text = await readPrivateFile(join(stateDirectory(env), LOCAL_STATE_FILE))
  if (text === undefined) {
    throw new Error('local_inventree_not_ready_run_up')
  }
  let state: { instance_id?: unknown; tokens?: { reader?: unknown } | null }
  try {
    state = JSON.parse(text)
  } catch {
    throw new Error('invalid_local_inventree_state')
  }
  const instanceId = state.instance_id
  const readToken = state.tokens?.reader
  if (typeof instanceId !== 'string' || !/^[a-f0-9]{32}$/.test(instanceId)) {
    throw new Error('invalid_local_inventree_state')
  }
  if (typeof readToken !== 'string' || !TOKEN.test(readToken)) {
    throw new Error('local_inventree_not_ready_run_up')
  }
  return { instanceId, readToken }
}

/**
 * The writer and reader tokens designation checks and the runner writes with. Only setup reads
 * the writer token, and only to put it in the runner's private configuration.
 */
export async function readLocalWriter(
  env: Record<string, string | undefined> = process.env,
): Promise<{ writerToken: string; readerToken: string }> {
  const text = await readPrivateFile(join(stateDirectory(env), LOCAL_STATE_FILE))
  let tokens: { reader?: unknown; writer?: unknown } | null | undefined
  try {
    tokens = text === undefined ? undefined : JSON.parse(text).tokens
  } catch {
    throw new Error('invalid_local_inventree_state')
  }
  const writerToken = tokens?.writer
  const readerToken = tokens?.reader
  if (
    typeof writerToken !== 'string' ||
    !TOKEN.test(writerToken) ||
    typeof readerToken !== 'string' ||
    !TOKEN.test(readerToken)
  ) {
    throw new Error('local_inventree_not_ready_run_up')
  }
  return { writerToken, readerToken }
}

/** The client `pnpm dev:inventree up` registered for signing in to the app. */
export async function readLocalSignInClient(
  env: Record<string, string | undefined> = process.env,
): Promise<{ clientId: string; clientSecret: string }> {
  const text = await readPrivateFile(join(stateDirectory(env), LOCAL_STATE_FILE))
  let client: { client_id?: unknown; client_secret?: unknown } | null | undefined
  try {
    client = text === undefined ? undefined : JSON.parse(text).sign_in
  } catch {
    throw new Error('invalid_local_inventree_state')
  }
  const clientId = client?.client_id
  const clientSecret = client?.client_secret
  if (
    typeof clientId !== 'string' ||
    !/^[a-f0-9]{40}$/.test(clientId) ||
    typeof clientSecret !== 'string' ||
    !/^[a-f0-9]{64}$/.test(clientSecret)
  ) {
    throw new Error('local_inventree_not_ready_run_up')
  }
  return { clientId, clientSecret }
}
