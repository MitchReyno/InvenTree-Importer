import { useState } from 'react'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  BatchDefaultsDto,
  BatchDefaultsUpdateDto,
  CatalogueModelDto,
  CatalogueRecordDto,
} from '@invimport/contracts'
import {
  IntakeRequestError,
  agentsClient,
  batchDefaultsClient,
  catalogueClient,
  headerClient,
} from '@invimport/contracts/client'
import { captureSnapshot } from '@invimport/contracts/testing'
import { createServerQueryClient } from '#/queries/client'
import { pageClient } from '#/test/page-client'
import { serverQueryKey } from '#/queries/scope'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Main, PageContent } from '#/components/AppLayout'
import { ApiClientsProvider, HeaderObservationsProvider } from '#/context'
import { settingsSection, settingsSubsection } from '#/navigation/app-route'
import { useNavigationGuard } from '#/navigation/useNavigationGuard'
import { Settings } from '../Settings'
import { AgentReadinessStrip } from '#/components/agents/AgentReadinessStrip'
import {
  fakeApplyCredentials,
  fakeCredentialCommands,
  fakeProviderStatus,
  fakeReadiness,
} from './fake-runner'
import { fakeModelCatalog, fixtureListState, fixtureSettings } from './fake-model-catalog'

const scope = {
  origin: 'http://localhost:3000',
  actorId: '30000000-0000-4000-8000-000000000003',
  targetId: '40000000-0000-4000-8000-000000000004',
  targetContextId: '50000000-0000-4000-8000-000000000005',
}
const identity = {
  actor_id: scope.actorId,
  target_id: scope.targetId,
  target_context_id: scope.targetContextId,
}
const batchId = '10000000-0000-4000-8000-000000000001'

// The model list state comes from the address (`?models=failed`), for each state's capture.
const listState = fixtureListState()
const { published, ...models } = fakeModelCatalog(listState)
let saved: AgentSettingsDto = fixtureSettings(listState)

/** A read no Settings page makes. */
const unusedHere = async () => {
  throw new Error('owned_fixture_unused_read')
}

/** An in-memory agents client; the fake VM in `fake-runner.ts` answers the credential dialogs. */
const agents = pageClient(agentsClient, {
  settings: async () => saved,
  saveSettings: async (input: AgentSettingsUpdateDto) => {
    const {
      expected_revision,
      save_id: _saveId,
      page_save: _page,
      credentials: _credentials,
      ...fields
    } = input
    if (expected_revision !== saved.revision) {
      throw new IntakeRequestError(412, 'revision_conflict')
    }
    for (const change of fakeApplyCredentials(input)) {
      if (change.models && change.checkedAt) {
        published(change.provider, change.authentication, change.models, change.checkedAt)
      }
    }
    saved = { ...fields, revision: String(Number(expected_revision) + 1) }
    return saved
  },
  sessions: async () =>
    sessionList({
      sessions: [1, 2, 3, 4].map((index) =>
        sessionRow({
          attempt_id: S.attempt(index),
          job_id: S.job(index),
          batch_id: batchId,
          subject_id: null,
          state: index < 4 ? 'running' : 'queued',
          occupies_lane: index < 4,
        }),
      ),
      totals: { slots_in_use: 3, queued: 1, waiting: 0 },
    }),
  failure: async () => {
    throw new Error('owned_fixture_no_failure')
  },
  pause: async (batch_id, paused) => ({ batch_id, paused }),
  pauseAll: async (paused: boolean) => ({ paused, batch_ids: [] }),
  deliverInstructions: async () => ({ sessions: 0, woken: 0 }),
  providerStatus: async () => {
    await new Promise((resolve) => setTimeout(resolve, 150))
    return fakeProviderStatus(saved.revision)
  },
  readiness: async () => fakeReadiness(saved),
  rawOutput: unusedHere,
  rawOutputTurn: unusedHere,
  credentialHolds: unusedHere,
  // The same failures the status read names, as both come from the stored sessions.
  signInFailures: async () => {
    const { claude, codex } = fakeProviderStatus(saved.revision)
    return { claude: claude.last_sign_in_failure, codex: codex.last_sign_in_failure }
  },
  ...fakeCredentialCommands,
  ...models,
})

// Staged for the demo: once checked, InvenTree has refused the token, and later reads say so,
// until a replacement is saved. The fixture refuses a replacement spelled `refused-token`.
let tokenRefused = false
let savedAt: string | null = null

const connection = async () => ({
  ...identity,
  target: {
    kind: 'owned_test',
    writes: 'owned_test',
    state: tokenRefused ? 'unavailable' : 'reachable',
    freshness: 'fresh',
    observed_at: new Date().toISOString(),
    failure_code: tokenRefused ? 'unauthorized' : null,
    navigation_url: 'https://inventory.example.test/',
    label: 'Bench test InvenTree',
    version: tokenRefused ? null : '1.1.0',
    credential_source: savedAt ? 'saved' : 'environment',
    credential_saved_at: savedAt,
  },
})

const header = pageClient(headerClient, {
  checkConnection: async () => {
    await new Promise((resolve) => setTimeout(resolve, 900))
    tokenRefused = savedAt === null
    return connection()
  },
  replaceInventoryCredential: async ({ token }) => {
    await new Promise((resolve) => setTimeout(resolve, 900))
    if (token === 'refused-token') {
      throw new IntakeRequestError(422, 'token_refused')
    }
    tokenRefused = false
    savedAt = new Date().toISOString()
    return { credential_source: 'saved', credential_saved_at: savedAt }
  },
  revertInventoryCredential: async () => {
    savedAt = null
    return { credential_source: 'environment', credential_saved_at: null }
  },
  connection,
  work: async () => ({
    ...identity,
    observed_at: new Date().toISOString(),
    work: [],
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    batch_steps: [],
  }),
})

/** The batch screen's read, which names the batch on the back link. */
function batchReads() {
  const cache = createServerQueryClient()
  cache.setQueryData(
    serverQueryKey(scope, 'capture', batchId),
    captureSnapshot({ id: batchId, title: 'Mouser 3381-22', revision: '4' }),
  )
  return cache
}

/** Settings opened from a batch's Processing tab; the hash picks the section. */
const locations: CatalogueRecordDto[] = [
  {
    kind: 'location',
    pk: '11',
    name: 'Incoming',
    description: 'Parts waiting for check-in',
    path: 'Bench/Incoming',
    parent_pk: null,
    structural: false,
  },
  {
    kind: 'location',
    pk: '12',
    name: 'Drawer 4',
    description: 'Resistors',
    path: 'Bench/Drawer 4',
    parent_pk: null,
    structural: false,
  },
]
const suppliers: CatalogueRecordDto[] = [
  { kind: 'supplier', pk: '7', name: 'Mouser Electronics', description: '', manufacturer: false },
  { kind: 'supplier', pk: '8', name: 'DigiKey', description: '', manufacturer: false },
]
const records: Record<CatalogueModelDto, CatalogueRecordDto[]> = {
  location: locations,
  supplier: suppliers,
  category: [],
  manufacturer: [],
  parameter_template: [],
  part: [],
}

/** In-memory catalogue for the Settings pickers. */
const catalogue = pageClient(catalogueClient, {
  candidatesAll: async (model: CatalogueModelDto) => ({
    model,
    target_context_id: scope.targetContextId,
    candidates: records[model],
    coverage: { loaded: records[model].length, total: records[model].length, truncated: false },
  }),
  searchAll: async (model: CatalogueModelDto, query: string) => ({
    model,
    target_context_id: scope.targetContextId,
    query,
    results: records[model].filter((record) =>
      record.name.toLowerCase().includes(query.toLowerCase()),
    ),
    coverage: { loaded: 0, total: 0, truncated: false },
    exact_id: { status: 'not_requested' as const },
  }),
  candidates: unusedHere,
  search: unusedHere,
  categoryMappings: unusedHere,
})

// The saved supplier was deleted in InvenTree, so Settings says so.
let savedDefaults: BatchDefaultsDto = {
  revision: '2',
  location: { pk: '11', label: 'Incoming', status: 'found' },
  supplier: { pk: '9', label: null, status: 'not_found' },
}

const batchDefaults = pageClient(batchDefaultsClient, {
  read: async () => savedDefaults,
  save: async ({ expected_revision, location_pk, supplier_pk }: BatchDefaultsUpdateDto) => {
    const named = (list: CatalogueRecordDto[], pk: string | null) => {
      const record = list.find((item) => item.pk === pk)
      if (!pk) {
        return null
      }
      // A saved record InvenTree no longer has stays saved, reported as not found.
      return record
        ? { pk, label: record.name, status: 'found' as const }
        : { pk, label: null, status: 'not_found' as const }
    }

    savedDefaults = {
      revision: String(Number(expected_revision) + 1),
      location: named(locations, location_pk),
      supplier: named(suppliers, supplier_pk),
    }
    return savedDefaults
  },
})

export function SettingsProof() {
  const [cache] = useState(batchReads)
  // The app's guard follows the hash, so the sub-nav's scrolling replaces the address as in the app.
  const { route, routeFromScroll, replaceSubsection, reopenSubsection, onDirtyChange } =
    useNavigationGuard()

  return (
    <ServerStateProvider scope={scope} client={cache}>
      <GlobalStyle />
      <HeaderObservationsProvider client={header}>
        <ApiClientsProvider value={{ catalogue, batchDefaults }}>
          <Main>
            <AgentReadinessStrip client={agents} />
            <PageContent $width="content">
              <Settings
                section={settingsSection(route)}
                subsection={settingsSubsection(route)}
                routeFromScroll={routeFromScroll}
                replaceSubsection={replaceSubsection}
                onSubsectionReopened={reopenSubsection}
                returnTo={`${batchId}/processing/overview`}
                agents={agents}
                onDirtyChange={onDirtyChange}
              />
            </PageContent>
          </Main>
        </ApiClientsProvider>
      </HeaderObservationsProvider>
    </ServerStateProvider>
  )
}
