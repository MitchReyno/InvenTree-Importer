import '#/time/install.ts'
import { mkdir, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { database } from '#/db/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output/storage.service.ts'
import { raiseConnectionLimit, WEB_CONNECTION_LIMIT } from './connection-limit.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { assertStateServer, readDevState, type DevState } from './state.ts'
import { developmentAdmin, serverIdentity } from './pg-identity.ts'
import { developmentTarget, type DevelopmentTarget } from './target.ts'
import { fakeState } from './fake-setup.ts'
import { readonlyState } from './readonly-setup.ts'
import { readLocalInventree } from './local-inventree.ts'
import { requireWriterState, writerSetup } from './writer-setup.ts'
import { setupRefusal } from './setup-refusal.ts'
import { ensureAgentWriter } from './agent-writer.ts'
import { grantRetainedRunner } from './retained-grants.ts'
import { logRole } from './allocation-log.ts'
import { grantLogin } from './logins.ts'

function adminUrl() {
  return developmentAdmin(process.env)
}

async function provisionState(root: string, target: DevelopmentTarget): Promise<DevState> {
  const admin = await adminUrl()
  if (target.kind === 'fake') {
    return fakeState(root, admin)
  }
  const instanceId =
    target.kind === 'local-inventree'
      ? (await readLocalInventree(process.env)).instanceId
      : undefined
  return readonlyState(root, admin, target, instanceId)
}

async function newState(
  root: string,
  target: DevelopmentTarget,
  serverId: string,
): Promise<DevState> {
  await writeFile(
    join(root, 'initializing'),
    'Retained first-setup marker. app.json records completed setup; inspect interrupted setup before retrying.\n',
    { flag: 'wx', mode: 0o600 },
  )
  await mkdir(join(root, 'retained'), { mode: 0o700 })
  const provisioned = await provisionState(root, target)
  const state = { ...provisioned, serverId }
  await writeFile(join(root, 'app.json'), JSON.stringify(state), { flag: 'wx', mode: 0o600 })
  return state
}

async function main() {
  const root = process.env.INTAKE_APP_STATE
  if (!root) {
    throw new Error('dev_state_required')
  }
  const target = developmentTarget(process.env)
  await requireWriterState(root, target, process.env)
  const serverId = await serverIdentity(process.env)
  try {
    await access(join(root, 'app.json'))
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
    await newState(root, target, serverId)
  }
  const state = await readDevState(root)
  assertStateServer(state, serverId)
  const instanceId =
    target.kind === 'local-inventree'
      ? (await readLocalInventree(process.env)).instanceId
      : undefined
  if (
    (state.version === 1 && target.kind !== 'fake') ||
    (state.version === 2 &&
      (target.kind !== 'read-only' ||
        state.target.origin !== target.origin ||
        state.target.credentialRef !== target.credentialRef ||
        state.target.live !== target.live)) ||
    (state.version === 3 && (target.kind !== 'local-inventree' || state.instanceId !== instanceId))
  ) {
    throw new Error('development_target_binding_changed')
  }
  const url = await adminUrl()
  url.pathname = `/${state.databaseName}`
  const db = database(url.toString())
  try {
    await migrate(db.pool)
    const apiRole = new URL(state.apiUrl).username
    const processingRole = new URL(state.processingUrl).username
    const mediaRole = new URL(state.mediaUrl).username
    await grantLogin(db.pool, apiRole, 'api')
    await grantRetainedRunner(db.pool, state)
    await raiseConnectionLimit(db.pool, apiRole, WEB_CONNECTION_LIMIT)
    await grantLogin(db.pool, processingRole, 'processing')
    // A namespace made before the worker kept a raw output connection gets room for it here.
    await raiseConnectionLimit(db.pool, processingRole, PROCESSING_CONNECTION_LIMIT)
    await grantLogin(db.pool, mediaRole, 'media')
    await ensureAgentWriter(db.pool, root, url.toString(), logRole)
    await writerSetup(db.pool, root, state, process.env)
  } finally {
    await db.close()
  }
  process.stdout.write(
    'Owned development state ready; data retained across application restarts.\n',
  )
}

runEntrypoint('dev-setup', main, (error) => process.stderr.write(setupRefusal(error)))
