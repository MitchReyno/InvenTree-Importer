import type { AgentEffortDto, AgentProviderId, AgentSettingsStage } from '@invimport/contracts'

export const PROVIDERS = ['claude', 'codex'] as const satisfies readonly AgentProviderId[]
export const PROVIDER_LABEL: Record<AgentProviderId, string> = { claude: 'Claude', codex: 'Codex' }
export const STAGE_LABEL: Record<AgentSettingsStage, string> = {
  examine: 'Examine',
  research: 'Research',
  images: 'Images',
  inventory: 'Inventory',
}
/** The model ID pattern the server checks, so the form says so before sending. */
export const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

/**
 * A step's choice in the form: '' is Default. A saved effort is kept as it is until the step's
 * choice is replaced; absent is Default.
 */
export type StepChoice = { provider: AgentProviderId | ''; model: string; effort?: AgentEffortDto }
