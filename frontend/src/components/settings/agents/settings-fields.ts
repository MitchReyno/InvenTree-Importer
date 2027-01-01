import {
  type AgentInstructionStage,
  type AgentProviderId,
  type AgentSettingsDto,
  type AgentSettingsStage,
} from '@invimport/contracts'

/** The settings a save sends, without the revision it is sent under. */
export type SettingsFields = Omit<AgentSettingsDto, 'revision'>

/** A stage whose sessions take a group of lots. */
type LotGroupStage = keyof AgentSettingsDto['lots_per_session']

/** One setting of the page, as its changes and conflicts are told apart. */
export type FieldKey =
  | `providers.${AgentProviderId}.enabled`
  | `providers.${AgentProviderId}.authentication`
  | `providers.${AgentProviderId}.default_model`
  | `providers.${AgentProviderId}.default_effort`
  | 'default_provider'
  | `stage_selections.${AgentSettingsStage}`
  | `stage_instructions.${AgentInstructionStage}`
  | 'session_concurrency'
  | `lots_per_session.${LotGroupStage}`
  | 'new_batch_instructions'
  | 'part_description_style'
  | 'auto_tags_default'
  | 'low_confidence'
  | 'important_fields'
  | 'web.public_pages'
  | 'web.prefer_datasheets'

type ProviderField = 'enabled' | 'authentication' | 'default_model' | 'default_effort'

function providerKey(key: FieldKey): [AgentProviderId, ProviderField] | undefined {
  const [group, provider, field] = key.split('.')
  if (group !== 'providers') {
    return undefined
  }
  return [provider as AgentProviderId, field as ProviderField]
}

function stageKey(key: FieldKey): AgentSettingsStage | undefined {
  const [group, stage] = key.split('.')
  return group === 'stage_selections' ? (stage as AgentSettingsStage) : undefined
}

function instructionKey(key: FieldKey): AgentInstructionStage | undefined {
  const [group, stage] = key.split('.')
  return group === 'stage_instructions' ? (stage as AgentInstructionStage) : undefined
}

function lotsKey(key: FieldKey): LotGroupStage | undefined {
  const [group, stage] = key.split('.')
  return group === 'lots_per_session' ? (stage as LotGroupStage) : undefined
}

/** One field's value; a step on Default, or without instructions, reads as `undefined`. */
export function fieldValue(settings: SettingsFields, key: FieldKey): unknown {
  const provider = providerKey(key)
  if (provider) {
    return settings.providers[provider[0]][provider[1]]
  }
  const stage = stageKey(key)
  if (stage) {
    return settings.stage_selections[stage]
  }
  const instructed = instructionKey(key)
  if (instructed) {
    return settings.stage_instructions[instructed]
  }
  const lots = lotsKey(key)
  if (lots) {
    return settings.lots_per_session[lots]
  }
  if (key === 'web.public_pages') {
    return settings.web.public_pages
  }
  if (key === 'web.prefer_datasheets') {
    return settings.web.prefer_datasheets
  }
  if (key === 'important_fields') {
    // A set: marking a field again after clearing it changes nothing.
    return [...settings.important_fields].sort()
  }
  return settings[key as keyof SettingsFields]
}

/** A value as text, with object keys in one order: the server's stored order isn't the page's. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined'
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`
  }
  const entries = Object.entries(value)
    .filter(([, held]) => held !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))

  return `{${entries.map(([name, held]) => `${JSON.stringify(name)}:${canonical(held)}`).join(',')}}`
}

export function sameField(a: SettingsFields, b: SettingsFields, key: FieldKey) {
  return canonical(fieldValue(a, key)) === canonical(fieldValue(b, key))
}

/** `target` with the given fields copied from `source`; every other field stays as it is. */
export function withFields(
  target: SettingsFields,
  source: SettingsFields,
  keys: Iterable<FieldKey>,
): SettingsFields {
  const next: SettingsFields = {
    ...target,
    providers: { claude: { ...target.providers.claude }, codex: { ...target.providers.codex } },
    stage_selections: { ...target.stage_selections },
    stage_instructions: { ...target.stage_instructions },
    lots_per_session: { ...target.lots_per_session },
    web: { ...target.web },
  }
  for (const key of keys) {
    const provider = providerKey(key)
    const stage = stageKey(key)
    const instructed = instructionKey(key)
    const lots = lotsKey(key)
    if (provider) {
      const [id, field] = provider
      const copied = { ...next.providers[id], [field]: source.providers[id][field] }
      // Default effort is absent rather than undefined, as the contract has it.
      if (copied.default_effort === undefined) {
        delete copied.default_effort
      }
      next.providers[id] = copied
    } else if (stage) {
      const choice = source.stage_selections[stage]
      if (choice) {
        next.stage_selections[stage] = { ...choice }
      } else {
        delete next.stage_selections[stage]
      }
    } else if (instructed) {
      // A step without instructions has no key, as the contract has it.
      const text = source.stage_instructions[instructed]
      if (text === undefined) {
        delete next.stage_instructions[instructed]
      } else {
        next.stage_instructions[instructed] = text
      }
    } else if (lots) {
      next.lots_per_session[lots] = source.lots_per_session[lots]
    } else if (key === 'web.public_pages') {
      next.web.public_pages = source.web.public_pages
    } else if (key === 'web.prefer_datasheets') {
      next.web.prefer_datasheets = source.web.prefer_datasheets
    } else if (key === 'important_fields') {
      next.important_fields = [...source.important_fields]
    } else {
      Object.assign(next, { [key]: source[key as keyof SettingsFields] })
    }
  }
  return next
}
