import {
  AGENT_SETTINGS_STAGES,
  AGENT_TEXT_LIMITS,
  type AgentProviderId,
  type AgentSettingsUpdateDto,
} from './agents.ts'
import { AGENT_INSTRUCTION_STAGES, STEP_INSTRUCTIONS_MAX_CHARACTERS } from './step-instructions.ts'

export const PAGE_PROBLEM_CODES = [
  'no_provider',
  'provider_off',
  'invalid_model',
  'invalid_text',
  'missing_credential',
  'expired_hold',
  'invalid_hold',
] as const
export interface AgentPageProblem {
  field: string
  code: (typeof PAGE_PROBLEM_CODES)[number]
}
export type AgentCredentialMethod = AgentSettingsUpdateDto['providers']['claude']['authentication']
export interface CredentialFacts {
  presence(
    provider: AgentProviderId,
    method: AgentCredentialMethod,
  ): 'present' | 'missing' | 'unknown'
  hold(
    provider: AgentProviderId,
    method: AgentCredentialMethod,
    id: string,
  ): 'held' | 'expired' | 'invalid'
}

const providers = ['claude', 'codex'] as const
const methods = ['subscription', 'api_key'] as const
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

function invalidText(value: string) {
  return value.includes('\u0000') || /\p{Cs}/u.test(value)
}

function credentialProblems(
  input: AgentSettingsUpdateDto,
  provider: AgentProviderId,
  facts: CredentialFacts,
) {
  const problems: AgentPageProblem[] = []
  const settings = input.providers[provider]
  for (const method of methods) {
    const change = input.credentials?.[provider]?.[method]
    const field = 'credentials.' + provider + '.' + method
    if (change && 'hold_id' in change) {
      const state = facts.hold(provider, method, change.hold_id)
      if (state !== 'held') {
        problems.push({ field, code: state === 'expired' ? 'expired_hold' : 'invalid_hold' })
      }
    } else if (
      settings.enabled &&
      settings.authentication === method &&
      (change?.remove || facts.presence(provider, method) === 'missing')
    ) {
      problems.push({ field, code: 'missing_credential' })
    }
  }
  return problems
}

/** Collect all page errors in display order. An unavailable status cannot prove absence. */
export function checkAgentSettingsPage(input: AgentSettingsUpdateDto, facts: CredentialFacts) {
  const problems: AgentPageProblem[] = []
  const anyEnabled = providers.some((provider) => input.providers[provider].enabled)
  if (!anyEnabled) {
    problems.push({ field: 'providers', code: 'no_provider' })
  }
  for (const provider of providers) {
    problems.push(...credentialProblems(input, provider, facts))
    const settings = input.providers[provider]
    const model = settings.default_model
    if (model.length > 128 || invalidText(model) || (settings.enabled && !modelId.test(model))) {
      problems.push({ field: 'providers.' + provider + '.default_model', code: 'invalid_model' })
    }
  }
  if (input.default_provider ? !input.providers[input.default_provider].enabled : anyEnabled) {
    problems.push({ field: 'default_provider', code: 'provider_off' })
  }
  for (const stage of AGENT_SETTINGS_STAGES) {
    const choice = input.stage_selections[stage]
    if (!choice) {
      continue
    }
    const field = 'stage_selections.' + stage
    if (!input.providers[choice.provider].enabled) {
      problems.push({ field, code: 'provider_off' })
    }
    if (!modelId.test(choice.model)) {
      problems.push({ field, code: 'invalid_model' })
    }
  }
  for (const stage of AGENT_INSTRUCTION_STAGES) {
    const text = input.stage_instructions[stage]
    if (text && ([...text].length > STEP_INSTRUCTIONS_MAX_CHARACTERS || invalidText(text))) {
      problems.push({ field: 'stage_instructions.' + stage, code: 'invalid_text' })
    }
  }
  for (const field of ['new_batch_instructions', 'part_description_style'] as const) {
    if (invalidText(input[field]) || [...input[field]].length > AGENT_TEXT_LIMITS[field]) {
      problems.push({ field, code: 'invalid_text' })
    }
  }
  return problems
}
