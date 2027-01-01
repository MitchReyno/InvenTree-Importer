import { writeFile } from 'node:fs/promises'
import { transaction } from '#/db/database.ts'
import {
  FIFTH_EFFECTS_BUILD,
  OWNED_FIFTH_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { prepareFakeInventory } from './fake-inventory.ts'
import { FAKE_READER_TOKEN } from './fake-tokens.ts'
import { provisionLogin } from './logins.ts'
import { provisionNamespace } from './namespace.ts'
import { activateOwnedDeployment, insertOwnedDeployment, ownedProfile } from './owned-deployment.ts'
import { createRetainedDatabase } from './retained-database.ts'
import type { FakeDevState } from './state.ts'
import { localGateRoot, localRunnerConfigPath } from './writer-files.ts'

/**
 * Provisions an app that writes to the mock InvenTree: its database, its deployment and gate, and
 * the runner's private configuration. A namespace on an earlier effects version is refused when
 * read, not migrated (`state.ts`).
 */
export async function fakeState(root: string, admin: URL): Promise<FakeDevState> {
  const db = await createRetainedDatabase(admin)
  try {
    const { schedulerUrl, ...common } = await provisionNamespace(db, root, {
      profile: 'owned-disposable',
    })
    const { target: targetId, context: contextId } = common.identity
    const origin = await prepareFakeInventory(db.pool)
    const deployment = await transaction(db.pool, (client) =>
      insertOwnedDeployment(client, {
        targetId,
        contextId,
        origin,
        build: FIFTH_EFFECTS_BUILD,
        capability: OWNED_FIFTH_EFFECTS_CAPABILITY,
      }),
    )
    const gateRoot = localGateRoot(root)
    await activateOwnedDeployment(gateRoot, deployment)

    const runnerConfig: ManualRunnerConfig = {
      runnerDatabaseUrl: await provisionLogin(db.pool, db.url, 'runner'),
      schedulerDatabaseUrl: schedulerUrl,
      applyDatabaseUrl: await provisionLogin(db.pool, db.url, 'apply'),
      gateRoot,
      deploymentId: deployment.deploymentId,
      profile: ownedProfile(deployment),
      mediaBlobRoot: common.blobRoot,
    }
    const runnerConfigPath = localRunnerConfigPath(root)
    await writeFile(runnerConfigPath, JSON.stringify(runnerConfig), { flag: 'wx', mode: 0o600 })
    return {
      version: 1,
      ...common,
      fakeUrl: await provisionLogin(db.pool, db.url, 'fake'),
      runnerConfig,
      runnerConfigPath,
      readKey: FAKE_READER_TOKEN,
    }
  } finally {
    await db.close()
  }
}
