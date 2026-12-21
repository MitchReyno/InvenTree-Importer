import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import type { CatalogViews, ProviderCatalogView } from '#/agents/model-catalog'
import { credentialNoun, type PageValues } from './page-draft'
import { PROVIDERS } from './provider-form'
import type { SettingsFields } from './settings-fields'

const METHOD_WORDS: Record<AgentProviderId, Record<AgentCredentialMethod, string>> = {
  claude: { api_key: 'API key', subscription: 'subscription' },
  codex: { api_key: 'API key', subscription: 'ChatGPT sign-in' },
}

/**
 * Each provider's list as the draft makes it. A held key or token whose check listed models shows
 * that list, read when it was checked. Any other credential or method change keeps the saved
 * credential's list, from an earlier sign-in and raising no warnings, until a read after the save.
 */
export function draftLists(views: CatalogViews, page: Page): CatalogViews {
  const lists = { ...views }
  for (const provider of PROVIDERS) {
    lists[provider] = draftList(views[provider], page)
  }

  return lists
}

/** The draft, what it was opened over, and the holds the server said ran out. */
type Page = {
  values: Pick<PageValues, 'providers' | 'credentials'>
  saved: Pick<SettingsFields, 'providers'>
  expired: ReadonlySet<string>
}

function draftList(
  view: ProviderCatalogView,
  { values, saved, expired }: Page,
): ProviderCatalogView {
  const provider = view.provider
  const method = values.providers[provider].authentication
  const change = values.credentials[provider][method]
  // A hold that ran out changes nothing a save could adopt.
  const held = change?.kind === 'hold' && !expired.has(change.hold.hold_id) ? change.hold : null
  if (held?.models) {
    const credential = credentialNoun(provider, method) === 'key' ? 'key' : 'token'

    return {
      ...view,
      state: 'current',
      waiting: false,
      notListed: false,
      builtin: false,
      warns: true,
      readFailed: false,
      reading: false,
      asked: false,
      overdue: false,
      models: held.models,
      readAt: held.checked_at,
      readIn: 'vm',
      source: 'api',
      draft: { kind: 'checked', credential },
    }
  }
  if (!held && method === saved.providers[provider].authentication) {
    return view
  }
  // A list read under the saved credential, unless the first read hasn't landed or none can.
  const read = !view.builtin && !view.waiting && view.state !== 'failed'

  return {
    ...view,
    state: read ? 'stale_sign_in' : view.state,
    warns: false,
    // Which models a key can use was read for the saved key, so it says nothing of the new one.
    models: view.models.map((model) =>
      model.usable === null ? model : { ...model, usable: null },
    ),
    draft: { kind: 'after_save', method: METHOD_WORDS[provider][method] },
  }
}
