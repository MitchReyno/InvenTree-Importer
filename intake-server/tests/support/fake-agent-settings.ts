import type { Route } from '@invimport/test-kit/fake-pool'
import type { CredentialKind, HoldState } from '#/agents/credentials/credential-holds.repository.ts'
import { FAKE_BINDING } from './fake-media-batch.ts'
import { fakeTables, type Row, type Tables } from './fake-tables.ts'

export const CLAUDE_KEY = { provider: 'claude', authentication: 'api_key' } as const
export const CLAUDE_TOKEN = { provider: 'claude', authentication: 'subscription' } as const
export const CODEX_KEY = { provider: 'codex', authentication: 'api_key' } as const

/** The `n`th credential version, as the guest names one. */
export const version = (n: number) => n.toString(16).padStart(32, '0')

const SCOPE = ['actor_id', 'target_id', 'target_context_id']

/** What migrations 0011 to 0083 default an `agent_settings` row's columns to. */
const SETTINGS_DEFAULTS = { receipts_pruned_through: '0' }

/**
 * One operator's agent settings and the paired worker's credentials, over their tables. A save's
 * receipt is a week old once its `aged` is set.
 */
export async function fakeAgentSettings(added: Tables = {}, routes: readonly Route[] = []) {
  const tables: Tables = {
    agent_settings: [],
    agent_provider_settings: [],
    agent_settings_save_receipt: [],
    agent_credential_hold: [],
    agent_credential_in_use: [],
    agent_credential_observed_default: [],
    agent_credential_check_list: [],
    agent_vm_model_catalog: [],
    ...added,
  }
  const rows = (table: string) => tables[table]!
  const matches = (row: Row, change: Row) =>
    Object.entries(change).every(([key, value]) => row[key] === value)
  const find = (table: string, change: Row) => rows(table).filter((row) => matches(row, change))
  const kindOf = ({ provider, authentication }: Row) => ({ provider, authentication })
  const scoped = ([actor_id, target_id, target_context_id]: readonly unknown[]) => ({
    actor_id,
    target_id,
    target_context_id,
  })
  const move = (held: Row[], state: unknown) => {
    held.forEach((row) => Object.assign(row, { state }))
    return { rows: [], rowCount: held.length }
  }
  const catalogue = (key: Row) => {
    const [row] = find('agent_vm_model_catalog', key)
    if (row) {
      return row
    }
    const added = { ...key, models: null, source: null, read_at: null, refresh_requested_at: null }
    rows('agent_vm_model_catalog').push(added)
    return added
  }

  const known: Route[] = [
    // `lockSettingsSave` and `lockVmCredentials`
    { match: /^SELECT pg_advisory_xact_lock/, reply: () => [] },
    { match: "SELECT pg_notify('bench_model_catalog','')", reply: () => [] },
    // `selectSettingsRevision`
    {
      match: 'SELECT revision::text AS revision',
      reply: (values) =>
        find('agent_settings', scoped(values)).map(({ revision }) => ({
          revision: String(revision),
        })),
    },
    // `deletePrunedReceipts`
    {
      match: 'DELETE FROM agent_settings_save_receipt',
      reply: (values) => {
        const spent = find('agent_settings_save_receipt', scoped(values)).filter(
          (row) => BigInt(String(row.revision)) <= BigInt(String(values[3])) || row.aged === true,
        )
        tables.agent_settings_save_receipt = rows('agent_settings_save_receipt').filter(
          (row) => !spent.includes(row),
        )
        const [settings] = find('agent_settings', scoped(values))
        if (settings && spent.length) {
          const through = [settings, ...spent].map((row) =>
            Number(row === settings ? row.receipts_pruned_through : row.revision),
          )
          settings.receipts_pruned_through = String(Math.max(...through))
        }
        return []
      },
    },
    // `credentialResolutions`: a selected version hides the guest's own default
    {
      match: 'SELECT provider,authentication,version_id,true AS selected',
      reply: () => [
        ...rows('agent_credential_in_use').map((row) => ({ ...row, selected: true })),
        ...rows('agent_credential_observed_default')
          .filter((row) => !find('agent_credential_in_use', kindOf(row)).length)
          .map((row) => ({ ...row, selected: false })),
      ],
    },
    // `holdStates`
    {
      match: 'SELECT provider,authentication,version_id,state,',
      reply: ([versions]) =>
        rows('agent_credential_hold').filter((row) =>
          (versions as unknown[]).includes(row.version_id),
        ),
    },
    // `adoptHold`
    {
      match: 'UPDATE agent_credential_hold SET state=$4, changed_at=clock_timestamp()',
      reply: ([provider, authentication, version_id, state]) =>
        move(
          find('agent_credential_hold', {
            provider,
            authentication,
            version_id,
            state: 'held',
            expired: false,
          }),
          state,
        ),
    },
    // `retireCredential`
    {
      match: 'SET state = $4, changed_at = clock_timestamp()',
      reply: ([provider, authentication, version_id, state]) =>
        move(
          find('agent_credential_hold', { provider, authentication, version_id }).filter((row) =>
            ['adopted', 'retired'].includes(String(row.state)),
          ),
          state,
        ),
    },
    // `selectCredentialVersion`
    {
      match: 'INSERT INTO agent_credential_in_use (provider,authentication,version_id)',
      reply: ([provider, authentication, version_id]) => {
        const kind = { provider, authentication }
        const [held] = find('agent_credential_in_use', kind)
        if (held) {
          held.version_id = version_id
        } else {
          rows('agent_credential_in_use').push({ ...kind, version_id })
        }
        return []
      },
    },
    // `publishCheckList`, for a version checked here and not yet read since
    {
      match:
        'INSERT INTO agent_vm_model_catalog AS c (provider, authentication, version_id, models',
      reply: ([provider, authentication, version_id]) => {
        const key = { provider, authentication, version_id }
        const held = find('agent_credential_hold', key).length > 0
        for (const { models } of held ? find('agent_credential_check_list', key) : []) {
          Object.assign(catalogue(key), {
            models,
            source: 'api',
            read_at: '2026-01-01 00:00:00+00',
          })
        }
        return []
      },
    },
    // `requestVersionRead`
    {
      match: 'INSERT INTO agent_vm_model_catalog(provider,authentication,version_id,refresh_',
      reply: ([provider, authentication, version_id]) => {
        catalogue({ provider, authentication, version_id }).refresh_requested_at = 'now'
        return []
      },
    },
    // `selectSettings`: Drizzle's columns in the schema's order, then the providers as one value
    {
      match: 'json_agg(json_build_object(',
      reply: (values) =>
        find('agent_settings', scoped(values)).map((row) => [
          ...SETTINGS_COLUMNS.map((column) => row[column]),
          find('agent_provider_settings', scoped(values)).map((provider) => ({
            provider: provider.provider,
            enabled: provider.enabled,
            authentication: provider.authentication,
            default_model: provider.default_model,
            default_effort: provider.default_effort,
          })),
        ]),
    },
  ]

  const fake = fakeTables(tables, [...routes, ...known], {
    keys: {
      agent_settings: SCOPE,
      agent_provider_settings: [...SCOPE, 'provider'],
      agent_settings_save_receipt: ['save_id'],
      idempotency_record: ['actor_id', 'action', 'resource_key', 'key'],
    },
    defaults: (table) => (table === 'agent_settings' ? SETTINGS_DEFAULTS : {}),
  })

  /** A version the guest checked and keeps for this database, in `state`. */
  const hold = (kind: CredentialKind, version_id: string, state: HoldState = 'held') => {
    const row: Row = { ...kindOf({ ...kind }), version_id, state, expired: false }
    rows('agent_credential_hold').push(row)
    return row
  }
  /** Makes `version_id` the credential in use, as an earlier save adopted it; null removed it. */
  const use = (kind: CredentialKind, version_id: string | null) => {
    if (version_id) {
      hold(kind, version_id, 'adopted')
    }
    rows('agent_credential_in_use').push({ ...kindOf({ ...kind }), version_id })
  }
  /** The guest's own default, which this database never adopted. */
  const observe = (kind: CredentialKind, version_id: string | null) => {
    rows('agent_credential_observed_default').push({ ...kindOf({ ...kind }), version_id })
  }
  return {
    ...fake,
    binding: FAKE_BINDING,
    client: await fake.pool.connect(),
    find,
    hold,
    observe,
    use,
  }
}

/** `agent_settings`' columns in the order `src/agents/schema.ts` declares them. */
const SETTINGS_COLUMNS = [
  'actor_id',
  'target_id',
  'target_context_id',
  'revision',
  'provider',
  'authentication',
  'model',
  'session_concurrency',
  'research_lots_per_session',
  'images_lots_per_session',
  'default_provider',
  'stage_selections',
  'stage_instructions',
  'new_batch_instructions',
  'part_description_style',
  'auto_tags_default',
  'low_confidence',
  'important_fields',
  'web_public_pages',
  'web_prefer_datasheets',
  'receipts_pruned_through',
]
