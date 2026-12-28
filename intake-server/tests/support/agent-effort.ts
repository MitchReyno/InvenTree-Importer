import { randomUUID } from 'node:crypto'
import type { AgentSettingsUpdateDto } from '@invimport/contracts'

/** Claude on as the default at High, Codex on with an API key at Medium; Research on Codex at Max. */
export function withEfforts(
  expected_revision: string,
  save_id: string = randomUUID(),
): AgentSettingsUpdateDto {
  return {
    page_save: 1,
    expected_revision,
    save_id,
    providers: {
      claude: {
        enabled: true,
        authentication: 'subscription',
        default_model: 'claude-opus-5-5',
        default_effort: 'high',
      },
      codex: {
        enabled: true,
        authentication: 'api_key',
        default_model: 'gpt-6.2-sol',
        default_effort: 'medium',
      },
    },
    default_provider: 'claude',
    stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' } },
    stage_instructions: {},
    session_concurrency: 2,
    lots_per_session: { research: 5, images: 8 },
    new_batch_instructions: '',
    part_description_style: '',
    auto_tags_default: false,
    low_confidence: 'provisional',
    important_fields: ['quantity'],
    web: { public_pages: true, prefer_datasheets: true },
  }
}

/** The same choices with every effort on Default. */
export function withoutEfforts(expected_revision: string): AgentSettingsUpdateDto {
  const settings = withEfforts(expected_revision)
  const { default_effort: _claude, ...claude } = settings.providers.claude
  const { default_effort: _codex, ...codex } = settings.providers.codex
  return {
    ...settings,
    providers: { claude, codex },
    stage_selections: { research: { provider: 'codex', model: 'gpt-6-luna' } },
  }
}
