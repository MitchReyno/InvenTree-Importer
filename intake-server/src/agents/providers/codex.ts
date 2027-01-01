import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

export const CODEX_CONFIG: Record<string, unknown> = {
  approval_policy: 'never',
  sandbox_mode: 'read-only',
  web_search: 'disabled',
  'features.shell_tool': false,
  'features.view_image': false,
  'features.apps': false,
  'features.plugins': false,
  'features.remote_plugin': false,
  'features.memories': false,
  'features.multi_agent': false,
  'features.request_permissions_tool': false,
  'skills.bundled.enabled': false,
  'history.persistence': 'none',
}

/** The dedicated home must hold no configuration, hooks, skills or plugins of its own. */
export async function rejectHostCustomizations(home: string) {
  for (const name of ['config.toml', 'hooks.json', 'skills', 'plugins']) {
    try {
      await lstat(join(home, name))
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      throw new NativeSessionError('agent_home_unavailable')
    }
    throw new NativeSessionError('agent_home_customizations_refused')
  }
}
