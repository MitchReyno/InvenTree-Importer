import type { Pool } from 'pg'
import { claudeApiModels } from '#/agents/model-catalog/normalise.ts'
import type { BridgeCommandAnswer } from '#/agents/shared-vm/coordinator.ts'
import { log } from '#/events/log.ts'
import { insertCheckList } from './check-list.repository.ts'

/**
 * Stores a held check's model list and answers whether it did, since the reply to the API is too
 * small for a list. A list it can't normalise or store leaves the check held, with none.
 */
export async function storeCheckList(pool: Pool, answer: BridgeCommandAnswer) {
  if (answer.outcome !== 'held' || !('models_pages' in answer)) {
    return answer
  }
  const { models_pages: pages, ...held } = answer
  const models = answer.provider === 'claude' && pages ? normalised(pages) : null
  if (!models) {
    return { ...held, listed: false }
  }
  const authentication = 'kind' in answer ? 'api_key' : 'subscription'
  try {
    await insertCheckList(pool, { provider: 'claude', authentication }, answer.version_id, models)
  } catch (error) {
    log.warn({ event: 'credential_check_list_unstored', error })
    return { ...held, listed: false }
  }
  return { ...held, listed: true }
}

function normalised(pages: unknown[]) {
  try {
    return claudeApiModels(pages)
  } catch {
    return null
  }
}
