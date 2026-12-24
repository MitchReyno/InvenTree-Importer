import { nativeAgentHost } from '#/agents/environment.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { devConfig, processingConfig } from '#/config.ts'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { localDatabaseUrl, schedulerDatabaseUrl } from './database-urls.ts'

/**
 * The paired VM bridge this worker starts, or undefined without one. Checked before any
 * effect, so a misconfigured worker refuses before it recovers or touches retained sessions.
 */
function vmBridgeConfiguration(env: NodeJS.ProcessEnv, profileId: string) {
  if (vmAgentProfile(profileId) !== !!env.INTAKE_VM_PAIR) {
    throw new Error('session_agent_configuration_required')
  }
  if (!env.INTAKE_VM_PAIR) {
    return undefined
  }
  const port = Number(env.INTAKE_VM_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('session_agent_configuration_required')
  }
  return {
    pair: env.INTAKE_VM_PAIR,
    port,
    protectedHosts: bridgeProtectedHosts(env, profileId),
  }
}

/**
 * The session worker's configuration, read before it opens a pool, so a misconfigured worker
 * refuses before it has any effect. The first setting refused is the one reported.
 */
export function readSessionWorkerConfig(env: NodeJS.ProcessEnv) {
  // Recover-only mode (`pnpm agents:reap`) only checks held capacity.
  const recoverOnly = env.INTAKE_AGENT_RECOVER_ONLY === '1'
  const config = processingConfig(devConfig(env), env)
  if (!config.channelSecret) {
    throw new Error('session_agent_configuration_required')
  }
  const { channelSecret } = config
  const vmBridge = vmBridgeConfiguration(env, config.profileId)
  const schedulerUrl = schedulerDatabaseUrl(env.INTAKE_AGENT_SCHEDULER_DATABASE_URL)
  const host = nativeAgentHost(env)
  const agentDatabaseUrl = localDatabaseUrl(env.INTAKE_AGENT_DATABASE_URL)
  return { recoverOnly, config, channelSecret, vmBridge, schedulerUrl, host, agentDatabaseUrl }
}
