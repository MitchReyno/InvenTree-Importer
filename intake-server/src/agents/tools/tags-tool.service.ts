import type { SessionReadTagsArgsDto, TagLookupDto } from '@invimport/contracts'
import { requestLookup, settledLookup } from '#/agents/catalogue-lookup/ask.service.ts'
import type { FoundTag } from '#/agents/catalogue-lookup/lookup-model.ts'
import { automationRequested } from '#/capture/context-input.ts'
import { autoTagsOn } from '#/capture/settings-intent.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { refuse } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'
import { searchWords } from './vocabulary-tool.service.ts'

/** Whether a session may see InvenTree's tags: a Research session sealed with Auto tags on. */
export const seesTags = ({ manifest }: Pick<SessionPrincipal, 'manifest'>) =>
  manifest.stage === 'research' && automationRequested(manifest)

/**
 * `read_tags`: the tags InvenTree has, for a session that may suggest some. As `read_vocabulary`
 * does, it asks in one transaction, waits outside any, and answers in another that checks again.
 */
export async function readTagsTool(
  context: SessionToolContext,
  token: string,
  args: unknown,
): Promise<SessionToolOutput> {
  let lookupId: string | null = null

  const answering = (
    tags: (
      client: Parameters<typeof requestLookup>[0],
      principal: SessionPrincipal,
    ) => Promise<TagLookupDto | undefined>,
  ) =>
    withSession(context, token, { capture: false }, async (client, principal) => {
      if (!seesTags(principal) || !(await autoTagsOn(client, principal.batchId))) {
        refuse('tool_not_allowed', 'This batch isn’t set to have tags suggested; suggest none.')
      }
      const found = await tags(client, principal)
      return ok(client, principal, found ? { tags: found } : {})
    })

  const first = await answering(async (client, principal) => {
    const { search } = validated<SessionReadTagsArgsDto>('SessionReadTagsArgs', args)
    lookupId = await requestLookup(client, context.config, principal, {
      model: 'tag',
      query: search === undefined ? null : searchWords(search),
    })
    return lookupId ? undefined : { state: 'not_searched', reason: 'limit_reached' }
  })
  if (!first.result.ok || lookupId === null) {
    return first
  }

  const lookup = await settledLookup(context.pool, lookupId)
  return answering(async () =>
    lookup.state === 'answered'
      ? {
          state: 'searched',
          names: (lookup.matches as FoundTag[]).map(({ name }) => name),
          total: lookup.total!,
        }
      : { state: 'not_searched', reason: 'unavailable' },
  )
}
