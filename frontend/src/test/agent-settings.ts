import { expect } from 'vitest'
import {
  DEFAULT_MODEL_BEFORE_SAVE,
  type AgentProviderId,
  type AgentProviderSettingsDto,
  type AgentSelectionDto,
  type AgentSettingsDto,
  type AgentSettingsUpdateDto,
} from '@invimport/contracts'

const off = (provider: AgentProviderId): AgentProviderSettingsDto => ({
  enabled: false,
  authentication: 'subscription',
  default_model: DEFAULT_MODEL_BEFORE_SAVE[provider],
})

/** Saved agent settings with one provider on as the default (or none), every step on Default. */
export function agentSettings(
  revision: string,
  selection: AgentSelectionDto | null,
  overrides: Partial<Omit<AgentSettingsDto, 'revision'>> = {},
): AgentSettingsDto {
  const providers = { claude: off('claude'), codex: off('codex') }
  if (selection) {
    providers[selection.provider] = {
      enabled: true,
      authentication: selection.authentication,
      default_model: selection.model,
    }
  }
  return {
    revision,
    providers,
    default_provider: selection?.provider ?? null,
    stage_selections: {},
    stage_instructions: {},
    session_concurrency: 3,
    lots_per_session: { research: 5, images: 8 },
    new_batch_instructions: '',
    part_description_style: '',
    auto_tags_default: false,
    low_confidence: 'provisional',
    important_fields: ['quantity'],
    web: { public_pages: true, prefer_datasheets: true },
    ...overrides,
  }
}

/**
 * The same settings as the page's save sent under `expectedRevision`, matching any save ID: the
 * client generates one per save.
 */
export function agentSettingsUpdate(
  expectedRevision: string,
  selection: AgentSelectionDto | null,
  overrides: Partial<Omit<AgentSettingsDto, 'revision'>> = {},
): AgentSettingsUpdateDto {
  const { revision: _revision, ...fields } = agentSettings('0', selection, overrides)
  const anySaveId: string = expect.any(String)
  return { ...fields, page_save: 1, expected_revision: expectedRevision, save_id: anySaveId }
}
