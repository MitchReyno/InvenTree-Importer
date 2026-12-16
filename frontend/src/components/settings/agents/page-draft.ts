import {
  AGENT_INSTRUCTION_STAGES,
  AGENT_SETTINGS_STAGES,
  checkAgentSettingsPage,
  type AgentCredentialMethod,
  type AgentInstructionStage,
  type AgentPageProblem,
  type AgentProviderId,
  type AgentProviderSettingsDto,
  type AgentSettingsDto,
  type AgentSettingsStage,
  type AgentSettingsUpdateDto,
  type CredentialFacts,
  type CredentialHoldDto,
} from '@invimport/contracts'
import { PROVIDER_LABEL, PROVIDERS, STAGE_LABEL, type StepChoice } from './provider-form'
import { sameField, withFields, type FieldKey, type SettingsFields } from './settings-fields'

export const METHODS = [
  'subscription',
  'api_key',
] as const satisfies readonly AgentCredentialMethod[]

/** A credential the agent VM checked and holds unsaved. The browser keeps this reference only. */
export type HeldCredential = Pick<
  CredentialHoldDto,
  'hold_id' | 'checked_at' | 'expires_at' | 'model_count'
>

/**
 * What the draft does to one sign-in method's credential when the page saves. `seen` holds the
 * version in use the agent VM's status showed when the change was made (null for none), and is
 * absent when the agent VM hadn't said. `unread` names this page's saves that status may not
 * have shown yet (`unreadSaves`).
 */
export type CredentialDraft = ({ kind: 'hold'; hold: HeldCredential } | { kind: 'remove' }) & {
  seen?: readonly (string | null)[] | undefined
  unread?: readonly string[] | undefined
}

/** A version one of this page's saves named for a credential, while that save may have applied. */
export type SentVersion = { key: CredentialKey; saveId: string; version: string | null }

/**
 * This page's saves of one credential that a status read may not show yet: those sent after the
 * last one whose version the read does show. A save the read has caught up with needs no
 * accounting, so a later change elsewhere to what it left is still told apart.
 */
export function unreadSaves(sent: readonly SentVersion[], key: CredentialKey, read: string | null) {
  const own = sent.filter((version) => version.key === key)
  const shown = own.findLastIndex(({ version }) => version === read)

  return own.slice(shown + 1).map(({ saveId }) => saveId)
}

/**
 * What this page's own saves may have put in use since the status a draft change was made over:
 * the versions of its `unread` saves still in `sent`, which drops a save known not to have applied.
 */
export function ownVersions(
  draft: CredentialDraft | null,
  key: CredentialKey,
  sent: readonly SentVersion[],
) {
  const unread = draft?.unread ?? []

  return sent
    .filter((version) => version.key === key && unread.includes(version.saveId))
    .map(({ version }) => version)
}

/** The version a draft change leaves in use once its save applies: null for none. */
export function versionAfter(draft: CredentialDraft) {
  return draft.kind === 'hold' ? draft.hold.hold_id : null
}

/**
 * Whether what is in use changed elsewhere since a draft change was made, so saving it would
 * overwrite a credential put in use, or put back one removed. `inUse` is what the agent VM last
 * said: undefined while it hasn't. `own` is what this page's own saves may have put in use since
 * (`ownVersions`).
 */
export function changedElsewhere(
  draft: CredentialDraft | null,
  inUse: string | null | undefined,
  own: readonly (string | null)[] = [],
) {
  if (!draft?.seen || inUse === undefined) {
    return false
  }

  // Its own hold in use is this page's save, applied before its answer was read.
  return inUse !== versionAfter(draft) && !draft.seen.includes(inUse) && !own.includes(inUse)
}

export type CredentialKey = `credentials.${AgentProviderId}.${AgentCredentialMethod}`

/** One thing the page can change: a setting, or a sign-in method's credential. */
export type ChangeKey = FieldKey | CredentialKey

/** The whole Settings › Agents draft, as its one form holds it. */
export type PageValues = {
  providers: Record<AgentProviderId, AgentProviderSettingsDto>
  /** '' while none is chosen. */
  default_provider: AgentProviderId | ''
  stages: Record<AgentSettingsStage, StepChoice>
  /** '' is a step without instructions. */
  stage_instructions: Record<AgentInstructionStage, string>
  session_concurrency: number
  lots_per_session: AgentSettingsDto['lots_per_session']
  new_batch_instructions: string
  part_description_style: string
  auto_tags_default: boolean
  web: AgentSettingsDto['web']
  credentials: Record<AgentProviderId, Record<AgentCredentialMethod, CredentialDraft | null>>
}

const NO_CREDENTIAL_CHANGES: PageValues['credentials'] = {
  claude: { subscription: null, api_key: null },
  codex: { subscription: null, api_key: null },
}

export function credentialKey(
  provider: AgentProviderId,
  method: AgentCredentialMethod,
): CredentialKey {
  return `credentials.${provider}.${method}`
}

/** The provider and sign-in method a credential key names. */
export function credentialOf(key: CredentialKey) {
  const [, provider, method] = key.split('.') as [string, AgentProviderId, AgentCredentialMethod]

  return { provider, method }
}

/** The draft of saved settings: every field as saved, and no credential change. */
export function pageValues(settings: SettingsFields): PageValues {
  const stages = Object.fromEntries(
    AGENT_SETTINGS_STAGES.map((stage) => {
      const choice = settings.stage_selections[stage]

      return [stage, choice ? { ...choice } : { provider: '', model: '' }]
    }),
  ) as PageValues['stages']
  const instructions = Object.fromEntries(
    AGENT_INSTRUCTION_STAGES.map((stage) => [stage, settings.stage_instructions[stage] ?? '']),
  ) as PageValues['stage_instructions']

  return {
    providers: { claude: { ...settings.providers.claude }, codex: { ...settings.providers.codex } },
    default_provider: settings.default_provider ?? '',
    stages,
    stage_instructions: instructions,
    session_concurrency: settings.session_concurrency,
    lots_per_session: { ...settings.lots_per_session },
    new_batch_instructions: settings.new_batch_instructions,
    part_description_style: settings.part_description_style,
    auto_tags_default: settings.auto_tags_default,
    web: { ...settings.web },
    credentials: {
      claude: { ...NO_CREDENTIAL_CHANGES.claude },
      codex: { ...NO_CREDENTIAL_CHANGES.codex },
    },
  }
}

/** A provider's settings with Default effort absent, as the contract has it, not undefined. */
function providerFields(settings: AgentProviderSettingsDto): AgentProviderSettingsDto {
  const { default_effort: effort, ...rest } = settings

  return effort === undefined ? rest : { ...rest, default_effort: effort }
}

/** The settings the draft would save, in the contract's shape. Nothing is corrected on the way. */
export function draftFields(values: PageValues): SettingsFields {
  const stageSelections: SettingsFields['stage_selections'] = {}
  for (const stage of AGENT_SETTINGS_STAGES) {
    const { provider, model, effort } = values.stages[stage]
    if (provider) {
      stageSelections[stage] =
        effort === undefined ? { provider, model } : { provider, model, effort }
    }
  }
  const stageInstructions: SettingsFields['stage_instructions'] = {}
  for (const stage of AGENT_INSTRUCTION_STAGES) {
    const text = values.stage_instructions[stage]
    if (text !== '') {
      stageInstructions[stage] = text
    }
  }

  return {
    providers: {
      claude: providerFields(values.providers.claude),
      codex: providerFields(values.providers.codex),
    },
    default_provider: values.default_provider || null,
    stage_selections: stageSelections,
    stage_instructions: stageInstructions,
    session_concurrency: values.session_concurrency,
    lots_per_session: { ...values.lots_per_session },
    new_batch_instructions: values.new_batch_instructions,
    part_description_style: values.part_description_style,
    auto_tags_default: values.auto_tags_default,
    web: { ...values.web },
  }
}

type CredentialChanges = NonNullable<AgentSettingsUpdateDto['credentials']>

/** The draft's credential changes as a save names them; absent when there are none. */
function credentialChanges(values: PageValues): CredentialChanges | undefined {
  const changes: CredentialChanges = {}
  for (const provider of PROVIDERS) {
    for (const method of METHODS) {
      const draft = values.credentials[provider][method]
      if (draft) {
        changes[provider] = {
          ...changes[provider],
          [method]: draft.kind === 'hold' ? { hold_id: draft.hold.hold_id } : { remove: true },
        }
      }
    }
  }

  return Object.keys(changes).length > 0 ? changes : undefined
}

/** One save of the whole page under the revision it was loaded at. */
export function saveRequest(
  values: PageValues,
  expectedRevision: string,
  saveId: string,
): AgentSettingsUpdateDto {
  const credentials = credentialChanges(values)

  return {
    page_save: 1,
    expected_revision: expectedRevision,
    save_id: saveId,
    ...draftFields(values),
    ...(credentials ? { credentials } : {}),
  }
}

/** Every setting, in the order the page shows them. */
export const FIELD_KEYS: readonly FieldKey[] = [
  ...PROVIDERS.flatMap((provider) => [
    `providers.${provider}.enabled` as const,
    `providers.${provider}.authentication` as const,
    `providers.${provider}.default_model` as const,
    `providers.${provider}.default_effort` as const,
  ]),
  'default_provider',
  'session_concurrency',
  'lots_per_session.research',
  'lots_per_session.images',
  ...AGENT_SETTINGS_STAGES.map((stage) => `stage_selections.${stage}` as const),
  ...AGENT_INSTRUCTION_STAGES.map((stage) => `stage_instructions.${stage}` as const),
  'new_batch_instructions',
  'part_description_style',
  'auto_tags_default',
  'web.public_pages',
  'web.prefer_datasheets',
]

const PROVIDER_FIELD_LABEL = {
  enabled: 'on or off',
  authentication: 'sign-in',
  default_model: 'default model',
  default_effort: 'default effort',
} as const

const PLAIN_LABEL: Partial<Record<FieldKey, string>> = {
  default_provider: 'Default provider',
  session_concurrency: 'Sessions at once',
  'lots_per_session.research': 'Lots per Research session',
  'lots_per_session.images': 'Lots per Images session',
  new_batch_instructions: 'New-batch instructions',
  part_description_style: 'Part description style',
  auto_tags_default: 'Tag suggestions',
  'web.public_pages': 'Public web pages',
  'web.prefer_datasheets': 'Manufacturer datasheets',
}

function fieldLabel(key: FieldKey) {
  const [group, name, field] = key.split('.')
  if (group === 'providers') {
    const provider = PROVIDER_LABEL[name as AgentProviderId]

    return `${provider} ${PROVIDER_FIELD_LABEL[field as keyof typeof PROVIDER_FIELD_LABEL]}`
  }
  if (group === 'stage_selections') {
    return `${STAGE_LABEL[name as AgentSettingsStage]} model`
  }
  if (group === 'stage_instructions') {
    return `${STAGE_LABEL[name as AgentSettingsStage]} instructions`
  }

  return PLAIN_LABEL[key] ?? key
}

/** A step's change named for the part that changed: its model, its effort, or both. */
function stepLabel(key: FieldKey, draft: SettingsFields, saved: SettingsFields) {
  const [group, name] = key.split('.')
  if (group !== 'stage_selections') {
    return undefined
  }
  const stage = name as AgentSettingsStage
  const now = draft.stage_selections[stage]
  const before = saved.stage_selections[stage]
  const model = now?.provider !== before?.provider || now?.model !== before?.model
  const effort = now?.effort !== before?.effort
  if (model && effort) {
    return `${STAGE_LABEL[stage]} model and effort`
  }

  return `${STAGE_LABEL[stage]} ${model ? 'model' : 'effort'}`
}

/** What a sign-in method's credential is called: a token, a key, or a sign-in. */
export function credentialNoun(provider: AgentProviderId, method: AgentCredentialMethod) {
  if (method === 'api_key') {
    return 'key'
  }

  return provider === 'claude' ? 'token' : 'sign-in'
}

function credentialLabel(
  provider: AgentProviderId,
  method: AgentCredentialMethod,
  draft: CredentialDraft,
) {
  const noun = credentialNoun(provider, method)
  if (draft.kind === 'hold') {
    return `${PROVIDER_LABEL[provider]}’s new ${noun}`
  }

  return noun === 'sign-in' ? 'Codex sign-out' : `${PROVIDER_LABEL[provider]}’s ${noun} removal`
}

/** One unsaved change, named for the Save bar. */
export type PageChange = { key: ChangeKey; label: string }

/** What the draft changes against the saved settings, in page order. */
export function pageChanges(values: PageValues, saved: SettingsFields): PageChange[] {
  const draft = draftFields(values)
  const changes: PageChange[] = []
  for (const key of FIELD_KEYS) {
    if (!sameField(draft, saved, key)) {
      changes.push({ key, label: stepLabel(key, draft, saved) ?? fieldLabel(key) })
    }
  }
  for (const provider of PROVIDERS) {
    for (const method of METHODS) {
      const change = values.credentials[provider][method]
      if (change) {
        changes.push({
          key: credentialKey(provider, method),
          label: credentialLabel(provider, method, change),
        })
      }
    }
  }

  return changes
}

/**
 * What the draft changes against a draft whose save applied: that save's fields are what is
 * saved, and its credential changes are in place.
 */
export function pageChangesAfter(values: PageValues, applied: PageValues): PageChange[] {
  const since = new Set(changesSince(values, applied))

  return pageChanges(values, draftFields(applied)).filter((change) => since.has(change.key))
}

/** What the draft changes against a draft that was sent: the edits that save doesn't carry. */
export function changesSince(values: PageValues, sent: PageValues): ChangeKey[] {
  const draft = draftFields(values)
  const carried = draftFields(sent)
  const keys: ChangeKey[] = FIELD_KEYS.filter((key) => !sameField(draft, carried, key))
  for (const provider of PROVIDERS) {
    for (const method of METHODS) {
      const now = values.credentials[provider][method]
      if (JSON.stringify(now) !== JSON.stringify(sent.credentials[provider][method])) {
        keys.push(credentialKey(provider, method))
      }
    }
  }

  return keys
}

/** Each credential change the draft holds, which its next save carries. */
export function credentialDrafts(values: PageValues) {
  return PROVIDERS.flatMap((provider) =>
    METHODS.flatMap((method) => {
      const draft = values.credentials[provider][method]

      return draft ? [{ key: credentialKey(provider, method), draft }] : []
    }),
  )
}

/** The credentials the draft holds, which a discard or an abandoned page must release. */
export function heldCredentials(values: PageValues) {
  const held: { provider: AgentProviderId; method: AgentCredentialMethod; hold: HeldCredential }[] =
    []
  for (const provider of PROVIDERS) {
    for (const method of METHODS) {
      const draft = values.credentials[provider][method]
      if (draft?.kind === 'hold') {
        held.push({ provider, method, hold: draft.hold })
      }
    }
  }

  return held
}

/**
 * The draft moved onto newer settings: every field the operator changed since `base` keeps their
 * value, every other field takes the newer one, and credential changes stay. A field set back to
 * its `base` value after a save carried it as `sent` is the operator's change too. `both` names
 * the fields changed in both places.
 */
export function rebaseDraft(
  values: PageValues,
  base: SettingsFields,
  newer: SettingsFields,
  sent: SettingsFields = base,
) {
  const draft = draftFields(values)
  // TODO(#964): a value the operator chose that equals `base` and `sent` is not kept as theirs.
  const edited = FIELD_KEYS.filter(
    (key) => !sameField(draft, base, key) || !sameField(draft, sent, key),
  )
  const rebased = pageValues(withFields(newer, draft, edited))
  const both = edited.filter((key) => !sameField(base, newer, key))

  return { values: { ...rebased, credentials: values.credentials }, both }
}

/** The draft without one held credential, as Save the rest sends it. */
export function withoutCredential(values: PageValues, key: CredentialKey): PageValues {
  const [, provider, method] = key.split('.') as [string, AgentProviderId, AgentCredentialMethod]

  return {
    ...values,
    credentials: {
      ...values.credentials,
      [provider]: { ...values.credentials[provider], [method]: null },
    },
  }
}

/** A problem Save refuses the page for, with the words shown where it is. */
export type PageProblem = {
  key: ChangeKey | 'providers'
  code: AgentPageProblem['code']
  text: string
}

function otherProvider(provider: AgentProviderId) {
  return provider === 'claude' ? 'codex' : 'claude'
}

function problemText(problem: AgentPageProblem, values: PageValues) {
  const [group, name, field] = problem.field.split('.')
  if (problem.code === 'no_provider') {
    return 'Turn on at least one provider'
  }
  if (group === 'credentials') {
    const provider = name as AgentProviderId
    const noun = credentialNoun(provider, field as AgentCredentialMethod)
    if (problem.code === 'missing_credential') {
      return noun === 'sign-in' ? 'On, but not signed in' : `On, but no ${noun}`
    }
    if (problem.code === 'expired_hold') {
      return noun === 'sign-in'
        ? 'Sign in again: it wasn’t saved in time'
        : `Check the ${noun} again: it wasn’t saved in time`
    }

    return noun === 'sign-in' ? 'Sign in again' : `Check the ${noun} again`
  }
  if (problem.field === 'default_provider') {
    const chosen = values.default_provider
    if (!chosen) {
      return 'Choose a default provider'
    }

    return `${PROVIDER_LABEL[chosen]} is the default provider, but it’s off. Turn ${PROVIDER_LABEL[chosen]} on, or choose ${PROVIDER_LABEL[otherProvider(chosen)]}.`
  }
  if (group === 'stage_selections') {
    const provider = values.stages[name as AgentSettingsStage].provider
    if (problem.code === 'provider_off' && provider) {
      return `${PROVIDER_LABEL[provider]} is off. Choose another model or turn ${PROVIDER_LABEL[provider]} on.`
    }

    return 'Choose a model, or type an exact model ID.'
  }
  if (group === 'providers') {
    return `Choose a default model for ${PROVIDER_LABEL[name as AgentProviderId]}.`
  }

  return 'Too long, or holds a character that can’t be saved.'
}

/** The server's refusals and the page's own check name problems the same way. */
export function describeProblems(problems: readonly AgentPageProblem[], values: PageValues) {
  return problems.map((problem): PageProblem => ({
    key: problem.field as PageProblem['key'],
    code: problem.code,
    text: problemText(problem, values),
  }))
}

/**
 * The problems Save refuses the draft for, checked as the page would be after the save. A held
 * credential counts as in place unless the server has said its hold ran out.
 */
export function pageProblems(
  values: PageValues,
  presence: CredentialFacts['presence'],
  expired: ReadonlySet<string> = new Set(),
): PageProblem[] {
  const facts: CredentialFacts = {
    presence,
    hold: (_provider, _method, id) => (expired.has(id) ? 'expired' : 'held'),
  }

  return describeProblems(checkAgentSettingsPage(saveRequest(values, '0', 'check'), facts), values)
}
