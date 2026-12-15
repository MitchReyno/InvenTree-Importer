// The check a Claude subscription token gets before it is held as a version (design decision 5):
// Anthropic's `GET /v1/models` with the token as a Bearer credential, through the Anthropic-only
// egress, which the caller's `fetch` reaches through `NODE_USE_ENV_PROXY`.
import { CatalogReadError, isProviderAnswer } from '#/agents/model-catalog/normalise.ts'
import { anthropicModelPages } from '#/agents/model-catalog/readers.ts'
import { CLAUDE_TOKEN_PATTERN } from './credential-command.ts'
import type { EventLog } from '#/events/log.ts'
import { log } from '#/events/log.ts'

/**
 * `accepted` with the number of models the token lists; `refused` when Anthropic refuses it, or it
 * isn't a token's shape; `unavailable` when no answer could be had, which holds nothing.
 *
 * Every 401 or 403 is a refusal. The design's shape-only fallback needs an OAuth refusal recorded
 * from a live answer, and task 1 recorded none, so it ships disabled (decision 5).
 */
export type TokenCheck =
  { outcome: 'accepted'; modelCount: number } | { outcome: 'refused' } | { outcome: 'unavailable' }

export interface TokenCheckOptions {
  fetcher?: typeof fetch
  signal: AbortSignal
  /** Where a check that got no answer keeps why. */
  log?: EventLog
}

export async function checkClaudeToken(
  token: string,
  options: TokenCheckOptions,
): Promise<TokenCheck> {
  if (!CLAUDE_TOKEN_PATTERN.test(token)) {
    return { outcome: 'refused' }
  }
  let pages: unknown[]
  try {
    pages = await anthropicModelPages(
      { oauthToken: token },
      options.fetcher ?? fetch,
      options.signal,
    )
  } catch (error) {
    if (error instanceof CatalogReadError && error.code === 'signed_out') {
      return { outcome: 'refused' }
    }
    if (!isProviderAnswer(error)) {
      log.warn({ event: 'claude_token_check_unavailable', error })
    }
    return { outcome: 'unavailable' }
  }
  const modelCount = countModels(pages)
  if (modelCount === undefined) {
    log.warn({
      event: 'claude_token_check_unavailable',
      error: new CatalogReadError('malformed', { context: { models_page: 'no_data_list' } }),
    })
    return { outcome: 'unavailable' }
  }
  return { outcome: 'accepted', modelCount }
}

/** The models the pages list, or undefined when a page isn't a models list. */
function countModels(pages: unknown[]) {
  let count = 0
  for (const page of pages) {
    const data = (page as { data?: unknown } | null)?.data
    if (!Array.isArray(data)) {
      return undefined
    }
    count += data.filter((entry) => typeof (entry as { id?: unknown })?.id === 'string').length
  }
  return count
}
