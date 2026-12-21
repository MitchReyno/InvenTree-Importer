import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import {
  EFFECTS_BUILD,
  EFFECTS_CAPABILITY,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'

/** A mock namespace's ids, pinned so its files' bytes are the same on every run. */
const IDS = {
  actor: '00000000-0000-4000-8000-000000000001',
  target: '00000000-0000-4000-8000-000000000002',
  context: '00000000-0000-4000-8000-000000000003',
  earlier: '00000000-0000-4000-8000-000000000004',
  earlierEpoch: '00000000-0000-4000-8000-000000000005',
  stage: '00000000-0000-4000-8000-000000000006',
  stageEpoch: '00000000-0000-4000-8000-000000000007',
  store: '00000000-0000-4000-8000-000000000008',
}
const ORIGIN = 'http://127.0.0.1:4351'

/**
 * Writes a mock namespace as builds before `/4` left it, in the layouts commit `cac75cfa` wrote:
 * - `/1`: first setup (`src/dev/setup.ts`'s `newState` over `manualFixture({ media: true, effects:
 *   true })`): `initializing`, `app.json`, `agent-writer.json`, and under `retained/` the runner
 *   configuration, its gate with the `/1` activation, and the blob store;
 * - `/3`: then `src/dev/effects-migration.ts`'s `migrateDevEffects`, through
 *   `operations/effects-activation.service.ts` (`runnerConfigs`, `effectsRunnerConfigNames`,
 *   `stageActivation`): the stage writer's and the verify-only configurations beside
 *   `runner.json`, the gate's activation replaced by the `/3` one, and `app.json` naming both.
 *
 * Its runtime URLs name `databaseName` on a port nothing listens on, so a test that reads past
 * the refusal fails instead of reaching a database.
 */
export async function writeEarlierMockNamespace(
  root: string,
  capability: typeof EFFECTS_CAPABILITY | typeof STAGE_EFFECTS_CAPABILITY,
  databaseName: string,
) {
  const runtime = (role: string) => `postgres://intake_${role}:p@127.0.0.1:9/${databaseName}`
  const retained = join(root, 'retained')
  const gateRoot = join(retained, 'gate')
  const blobRoot = join(retained, 'blobs')
  await writeFile(
    join(root, 'initializing'),
    'Retained first-setup marker. app.json records completed setup; inspect interrupted setup before retrying.\n',
    { mode: 0o600 },
  )
  for (const directory of [
    retained,
    gateRoot,
    join(gateRoot, 'witnesses'),
    blobRoot,
    join(blobRoot, 'staging'),
    join(blobRoot, 'objects'),
  ]) {
    await mkdir(directory, { mode: 0o700 })
  }
  await writeFile(
    join(blobRoot, '.media-store.json'),
    JSON.stringify({ version: 'media-store/1', store_id: IDS.store }) + '\n',
    { mode: 0o600 },
  )
  const earlier = {
    runnerDatabaseUrl: runtime('runner'),
    schedulerDatabaseUrl: runtime('scheduler'),
    applyDatabaseUrl: runtime('apply'),
    gateRoot,
    deploymentId: IDS.earlier,
    profile: {
      kind: 'owned-disposable',
      targetId: IDS.target,
      contextId: IDS.context,
      origin: ORIGIN,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'owned-fake-token',
      attachmentCapability: MEDIA_CAPABILITY,
      effectsCapability: EFFECTS_CAPABILITY,
    },
    mediaBlobRoot: blobRoot,
  }
  const runnerConfigPath = join(retained, 'runner.json')
  await writeFile(runnerConfigPath, JSON.stringify(earlier), { mode: 0o600 })
  const activation = {
    enabled: true,
    targetId: IDS.target,
    contextId: IDS.context,
    origin: ORIGIN,
    continuity: 'manual-owned-fake-1',
  }
  const state: Record<string, unknown> = {
    version: 1,
    serverId: 'e'.repeat(32),
    databaseName,
    identity: { actor: IDS.actor, target: IDS.target, context: IDS.context },
    apiUrl: runtime('api'),
    processingUrl: runtime('processing'),
    mediaUrl: runtime('media'),
    fakeUrl: runtime('fake'),
    runnerConfig: earlier,
    runnerConfigPath,
    blobRoot,
    channelSecret: 'c'.repeat(64),
  }
  if (capability === EFFECTS_CAPABILITY) {
    await writeFile(
      join(gateRoot, 'activation.json'),
      canonical({
        ...activation,
        deploymentId: IDS.earlier,
        epoch: IDS.earlierEpoch,
        build: EFFECTS_BUILD,
        capability: EFFECTS_CAPABILITY,
      }),
      { mode: 0o600 },
    )
  } else {
    const stage = {
      ...earlier,
      deploymentId: IDS.stage,
      profile: { ...earlier.profile, effectsCapability: STAGE_EFFECTS_CAPABILITY },
    }
    const stagePath = join(retained, `runner-effects-3-${IDS.stage}.json`)
    const verifyPath = join(retained, `runner-verify-${IDS.stage}.json`)
    await writeFile(stagePath, JSON.stringify(stage), { mode: 0o600 })
    await writeFile(verifyPath, JSON.stringify({ ...earlier, verifyOnly: true }), { mode: 0o600 })
    await writeFile(
      join(gateRoot, 'activation.json'),
      canonical({
        ...activation,
        deploymentId: IDS.stage,
        epoch: IDS.stageEpoch,
        build: STAGE_EFFECTS_BUILD,
        capability: STAGE_EFFECTS_CAPABILITY,
      }),
      { mode: 0o600 },
    )
    Object.assign(state, {
      runnerConfig: stage,
      runnerConfigPath: stagePath,
      verifyRunnerConfigPath: verifyPath,
    })
  }
  await writeFile(
    join(root, 'agent-writer.json'),
    JSON.stringify({ url: runtime('agent_writer') }),
    { mode: 0o600 },
  )
  const text = JSON.stringify(state)
  await writeFile(join(root, 'app.json'), text, { mode: 0o600 })
  return text
}

/** Every entry under `root` with its kind, mode and, for a file, its bytes. */
export async function namespaceSnapshot(root: string) {
  const entries: Record<string, string> = {}
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const path = join(root, name)
    const stat = await lstat(path)
    const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other'
    const bytes = stat.isFile() ? (await readFile(path)).toString('base64') : ''
    entries[relative(root, path)] = `${kind} ${(stat.mode & 0o7777).toString(8)} ${bytes}`
  }
  return entries
}
