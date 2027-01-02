import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { catalogueClient } from '@invimport/contracts/client'
import { useRef, useState } from 'react'
import styled from 'styled-components'
import type { CatalogueModelDto, CatalogueRecordDto } from '@invimport/contracts'
import type { SettingsPorts } from '#/capture/types'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { GlobalStyle } from '#/components/GlobalStyle'
import { CaptureWorkspace } from '#/components/capture/CaptureWorkspace'
import { batchCommands } from '#/test/batch-commands'
import { pageClient, pageData } from '#/test/page-client'
import { savedSettings } from '#/test/saved-settings'
import { BatchCommandsProvider, type BatchCommands } from '#/context'

const scope = {
  origin: 'http://fixture.invalid',
  actorId: '30000000-0000-4000-8000-000000000003',
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: '40000000-0000-4000-8000-000000000004',
}
const lotId = '60000000-0000-4000-8000-000000000006'
const initial = pageData('CaptureSnapshot', {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  title: 'Synthetic bench receipts · separate packets',
  revision: '1',
  archived: false,
  updated_at: '2026-11-03T00:00:00Z',
  defaults: { location: { mode: 'unset' } },
  lots: [
    {
      ...OPERATOR_LOT,
      id: lotId,
      label: 'Packet A · opened bag',
      revision: '1',
      contribution_key: '80000000-0000-4000-8000-000000000008',
      part_subject_id: null,
      quantity: { mode: 'set', value: '12' },
      location: { mode: 'clear' },
    },
  ],
  parts: [],
  observations: [],
  notes: [
    {
      id: '90000000-0000-4000-8000-000000000009',
      subject_id: null,
      text: 'Synthetic receipt: keep the opened packet distinct from the unopened packet.',
      actor_id: scope.actorId,
      producer: 'human',
      created_at: '2026-11-03T00:00:00Z',
    },
  ],
  cursor: { stream_id: 'a0000000-0000-4000-8000-00000000000a', sequence: '0' },
})

const location = (pk: string, name: string, path: string): CatalogueRecordDto => ({
  kind: 'location',
  pk,
  name,
  description: '',
  path,
  parent_pk: null,
  structural: false,
})

const supplier = (pk: string, name: string): CatalogueRecordDto => ({
  kind: 'supplier',
  pk,
  name,
  description: '',
  manufacturer: false,
})

const records: Record<CatalogueModelDto, CatalogueRecordDto[]> = {
  location: [
    location('41', 'Incoming inspection drawer', 'Bench/Incoming inspection drawer'),
    location('42', 'Incoming inspection drawer', 'Store/Incoming inspection drawer'),
    location('43', 'Resistor drawer', 'Store/Resistor drawer'),
  ],
  supplier: [supplier('7', 'Mouser Electronics'), supplier('8', 'Digi-Key')],
  category: [],
  manufacturer: [],
  parameter_template: [],
  part: [],
}

const coverage = (model: CatalogueModelDto) => ({
  loaded: records[model].length,
  total: records[model].length,
  truncated: false,
})

const candidatesAll = async (model: CatalogueModelDto) => ({
  model,
  target_context_id: scope.targetContextId,
  candidates: records[model],
  coverage: coverage(model),
})

const searchAll = async (model: CatalogueModelDto, q: string) => ({
  model,
  target_context_id: scope.targetContextId,
  query: q,
  results: [],
  coverage: coverage(model),
  exact_id: { status: 'not_requested' as const },
})

const catalogue = pageClient(catalogueClient, {
  candidates: (_id, model) => candidatesAll(model),
  search: (_id, model, q) => searchAll(model, q),
  categoryMappings: async (_id, category_pk) => ({
    target_context_id: scope.targetContextId,
    category_pk,
    mappings: [],
  }),
  candidatesAll,
  searchAll,
})

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Owned synthetic Capture: in-memory saves and catalogue, no network, inventory or provider. */
export function CaptureSettingsProof() {
  const [batch, setBatch] = useState(initial)
  const saved = useRef(initial)
  const [log, setLog] = useState<string[]>([])

  const observe: BatchCommands['observe'] = async (model, pk) => {
    const record = [...records.location, ...records.supplier].find((item) => item.pk === pk)
    const observation = pageData('CaptureObservation', {
      id: `c0000000-0000-4000-8000-${pk.padStart(12, '0')}`,
      model,
      pk,
      target_context_id: scope.targetContextId,
      label: record?.name ?? `Record ${pk}`,
      observed_at: '2026-11-06T09:00:00.000Z',
      ...(model === 'company'
        ? { mapping: { kind: 'company', manufacturer: false, supplier: true } }
        : {}),
    })
    setBatch((current) => ({
      ...current,
      observations: [
        ...current.observations.filter((item) => item.id !== observation.id),
        observation,
      ],
    }))
    return observation
  }

  const ports: SettingsPorts = {
    connected: true,
    async save(change, revision, key) {
      await delay(300)
      if (revision !== saved.current.revision) {
        throw new Error('fixture_revision_conflict')
      }
      saved.current = pageData('CaptureSnapshot', {
        ...savedSettings(saved.current, change),
        observations: batch.observations,
      })
      setLog((items) => [
        ...items,
        `${saved.current.revision}: ${Object.keys(change.settings).join(', ')} (${key.slice(0, 8)})`,
      ])
      return saved.current
    },
    accept: (snapshot) => setBatch(snapshot),
    read: async () => saved.current,
    catalogue,
  }

  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Main>
        <p>Owned synthetic Capture fixture · in-memory saves, no inventory or provider requests.</p>
        <BatchCommandsProvider value={batchCommands({ edit: async () => true, observe })}>
          <CaptureWorkspace batch={batch} busy={false} settings={ports} />
        </BatchCommandsProvider>
        <ol aria-label="Acknowledged fixture saves">
          {log.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      </Main>
    </ServerStateProvider>
  )
}

const Main = styled.main`
  padding: 16px;
  max-width: 1440px;
  margin: auto;
`
