import { EMPTY_CAPTURE, AGENT_LOT, OPERATOR_LOT } from '@invimport/contracts/testing'
import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
import {
  applyRecordChange,
  emptySettingsIntent,
  projectRecords,
  type BatchAttentionDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type InventoryPartSpecDto,
} from '@invimport/contracts'
import {
  attentionClient,
  captureClient,
  catalogueClient,
  manualClient,
  processingClient,
  recordsClient,
} from '@invimport/contracts/client'
import { GlobalStyle } from '#/components/GlobalStyle'
import { pageClient, pageData } from '#/test/page-client'
import { Masthead } from '#/components/masthead/Masthead'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { Batch } from '#/components/batches/Batch'
import { Main } from '#/components/AppLayout'
import { useHashRoute } from '#/navigation/useHashRoute'
import { ApiClientsProvider } from '#/context'
import { category, categoryCatalogue } from '#/components/capture/fixtures/category-catalogue'

/**
 * Owned browser fixture: an in-memory capture client applies record edits with the shared
 * `applyRecordChange`, and records are projected with the server's `projectRecords`.
 */
const scope = {
  origin: location.origin,
  actorId: '30000000-0000-4000-8000-000000000003',
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: '40000000-0000-4000-8000-000000000004',
}
const batchId = '10000000-0000-4000-8000-000000000001'

const id = (prefix: string, n: number) =>
  `${prefix}0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

type Model = 'category' | 'parameter_template' | 'category_parameter' | 'company' | 'part'
const observations: CaptureSnapshotDto['observations'] = []

function observe<M extends Model>(model: M, pk: string, label: string, mapping?: object) {
  const observation = {
    id: id('9', observations.length + 1),
    model,
    pk,
    target_context_id: scope.targetContextId,
    label,
    observed_at: '2026-11-06T09:00:00Z',
    ...(mapping ? { mapping } : {}),
  }
  observations.push(observation as CaptureSnapshotDto['observations'][number])
  return { observation_id: observation.id, target_context_id: scope.targetContextId, model, pk }
}

const template = { kind: 'parameter_template', model_type: 'part.part', enabled: true }
const resistors = observe('category', '81', 'Resistors', { kind: 'category' })
const capacitors = observe('category', '82', 'Capacitors', { kind: 'category' })
observe('category', '83', 'Diodes', { kind: 'category' })
const resistance = observe('parameter_template', '201', 'Resistance', template)
const composition = observe('parameter_template', '202', 'Composition', template)
observe('parameter_template', '203', 'Dielectric', template)
observe('parameter_template', '204', 'Power', template)

const mapping = (pk: string, label: string, category: string, templatePk: string) =>
  observe('category_parameter', pk, label, {
    kind: 'category_parameter',
    category_id: category,
    template_id: templatePk,
  })

const resistorsResistance = mapping('301', 'Resistors · Resistance', '81', '201')
const resistorsComposition = mapping('302', 'Resistors · Composition', '81', '202')
mapping('303', 'Capacitors · Resistance', '82', '201')
const capacitorsComposition = mapping('304', 'Capacitors · Composition', '82', '202')
mapping('305', 'Capacitors · Dielectric', '82', '203')
mapping('306', 'Resistors · Power', '81', '204')
const crystals = observe('category', '84', 'Crystals', { kind: 'category' })
const frequency = observe('parameter_template', '205', 'Frequency', template)
const crystalsFrequency = mapping('307', 'Crystals · Frequency', '84', '205')
// Examine's reading of the crystal tray, which its identity and its facts rely on.
const trayReading = {
  kind: 'evidence_observation',
  evidence_observation_id: id('b', 1),
  revision: '1',
} as const
const trayReference = { kind: 'evidence_observation', evidence_observation_id: id('b', 1) } as const
// The tray photo Examine read, and the lot's observation set, which its records rely on.
const trayPhoto = {
  kind: 'media_version',
  evidence_id: id('b', 3),
  version_id: id('b', 2),
  sha256: 'b'.repeat(64),
} as const
// The batch note Research's values rest on, and the pages it says it read.
const batchNote = {
  kind: 'note',
  note_id: id('d', 1),
  // SHA-256 of BATCH_NOTE.
  text_sha256: '4664fcb3b55a9b7677d7942edfabc7131eb2d9198f2515f479dfed2399c7d7ff',
} as const
const BATCH_NOTE = 'Mouser order 3381-22, with a bag of loose parts from the bench.'

const page = (url: string) => ({ kind: 'web_page', url }) as const

const resistorPage = page('https://www.yageo.com/upload/media/product/RC0603.pdf')
const resistorListing = page('https://www.mouser.com/ProductDetail/603-RC0603FR-0710KL')
const capacitorPage = page('https://www.mouser.com/ProductDetail/80-C0805C104K5R')
const crystalPage = page('https://www.kds.info/datasheet/hc-49s.pdf')
const traySet = { kind: 'observation_set', lot_id: id('5', 6), version: '1' } as const

const company = (pk: string, label: string, manufacturer: boolean, supplier: boolean) =>
  observe('company', pk, label, { kind: 'company', manufacturer, supplier })

const yageo = company('12', 'Yageo', true, false)
company('13', 'KEMET', true, false)
company('15', 'Global Connector Technology', true, false)
company('14', 'Vishay', true, false)
const mouser = company('21', 'Mouser Electronics', false, true)
company('22', 'DigiKey', false, true)
const existingDiode = observe('part', '29', '1N4148 small-signal diode')

const resistorSpec: InventoryPartSpecDto = {
  name: '10 kΩ thick-film resistor 0603',
  description: '1%, 0.1 W, 0603 chip',
  category: resistors,
  parameters: [
    { template: resistance, category_mapping: resistorsResistance, value: '10 kΩ' },
    { template: composition, category_mapping: resistorsComposition, value: 'Thick film' },
  ],
  manufacturer: { company: yageo, mpn: 'RC0603FR-0710KL' },
  supplier: { company: mouser, sku: '603-RC0603FR-0710KL' },
  tags: ['SMD', '0603'],
}
const capacitorSpec: InventoryPartSpecDto = {
  name: '100 nF ceramic capacitor 0805',
  category: capacitors,
  parameters: [
    { template: composition, category_mapping: capacitorsComposition, value: 'Ceramic' },
  ],
  // Research proposed a manufacturer the target does not have yet (GCT), so none is set.
  manufacturer: null,
  supplier: { company: mouser, sku: '80-C0805C104K5R' },
  tags: ['SMD'],
}

const part = (n: number, label: string, choice: CaptureSnapshotDto['parts'][number]['choice']) => ({
  id: id('a', n),
  label,
  revision: '1',
  choice,
})

const lot = (n: number, label: string, partN: number) => ({
  ...OPERATOR_LOT,
  id: id('5', n),
  label,
  revision: '1',
  contribution_key: id('6', n),
  part_subject_id: id('a', partN),
  quantity: { mode: 'set' as const, value: String(n * 25) },
  location: { mode: 'inherit' as const },
})

let current: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  title: 'Mouser 3381-22 + bench bag',
  revision: '7',
  archived: false,
  updated_at: '2026-11-06T09:00:00Z',
  defaults: { location: { mode: 'unset' } },
  // Auto tags is on, so Research's tags are offered.
  settings_intent: {
    value: { ...emptySettingsIntent(), shared_tags: { manual: [], auto: true } },
    default_location_draft: null,
    version: '1',
    actor_id: scope.actorId,
    created_at: '2026-11-06T09:00:00Z',
  },
  parts: [
    part(1, '10 kΩ resistor', { mode: 'create', spec: resistorSpec }),
    part(2, '100 nF capacitor', { mode: 'create', spec: capacitorSpec }),
    part(3, 'ATmega328P microcontroller', { mode: 'unset' }),
    part(4, '1N4148 diode', { mode: 'set', value: existingDiode }),
  ],
  lots: [
    lot(1, '10 kΩ resistor 0603 — packet A', 1),
    lot(2, '10 kΩ resistor 0603 — packet B', 1),
    lot(3, '100 nF capacitors (cut tape)', 2),
    lot(4, 'ATmega328P microcontroller', 3),
    lot(5, '1N4148 diodes (loose)', 4),
    // Examine formed this lot from a photo; it has no Part until the operator confirms one.
    {
      ...AGENT_LOT,
      id: id('5', 6),
      label: '16 MHz crystals — tray',
      revision: '1',
      contribution_key: id('6', 6),
      part_subject_id: null,
      quantity: { mode: 'inherit' as const },
      location: { mode: 'inherit' as const },
      estimated_quantity: '40',
      quantity_basis: 'Two rows of 20 in the tray.',
      evidence_observation_ids: [id('b', 1)],
      observation_set_version: '1',
    },
  ],
  notes: [
    {
      id: batchNote.note_id,
      subject_id: null,
      text: BATCH_NOTE,
      actor_id: scope.actorId,
      created_at: '2026-11-06T09:00:00Z',
      producer: 'human',
    },
  ],
  observations,
  // The tray reading Examine's records cite, from the tray photo's label lines.
  evidence_observations: [
    {
      id: id('b', 1),
      revision: '1',
      supersedes_observation_id: null,
      agent_session_id: null,
      evidence_version_id: id('b', 2),
      page: 1,
      region: { kind: 'lines' as const, from_line: 1, to_line: 2 },
      readings: {
        markings: ['16.000', 'KDS 3K'],
        source_kind: 'label' as const,
        confidence: 'high' as const,
      },
      visible_count: 40,
      status: 'active' as const,
      origin: 'agent' as const,
      operator_edited: false,
      lot_id: id('5', 6),
      suggested_lot_ids: [],
    },
  ],
  cursor: { stream_id: '70000000-0000-4000-8000-000000000007', sequence: '0' },
}

// Research proposed the resistor's category, manufacturer and resistance; the operator set the rest.
/** What the server says of a job beside its work: one whose session runs can be cancelled. */
const attempt = (n: number, state: 'running' | 'ready') => ({
  revision: '1',
  state,
  attempt_id: id('c', n),
  input_sha256: 'a'.repeat(64),
  attempt_number: '1',
  qualification: 'native_unverified',
  can_cancel: state === 'running',
})

const processing = pageData('ProcessingSnapshot', {
  runner_status: 'native_unverified',
  batch_id: batchId,
  capture_revision: current.revision,
  archived: false,
  cursor: current.cursor,
  jobs: [
    {
      id: id('7', 1),
      ...attempt(1, 'running'),
      subject_id: id('5', 1),
      stage: 'research',
      proposals: [
        {
          id: id('8', 1),
          message_id: id('8', 2),
          currentness: { state: 'current' },
          value: {
            schema_version: 'research/1',
            subject_id: id('5', 1),
            summary: 'Yageo RC0603 thick-film resistor.',
            sources: [batchNote, resistorPage, resistorListing],
            relies_on: { fields: ['research'], sources: [batchNote] },
            category: {
              choice: 'existing',
              reference: resistors,
              sources: [resistorPage],
              confidence: 'high',
              reason: 'the other 0603 resistors live here and share its templates',
              alternative: { name: 'Thick film resistors', reason: 'a new sub-category' },
            },
            parameters: [
              {
                name: 'Resistance',
                template: resistance,
                category_mapping: resistorsResistance,
                value: '10 kΩ',
                sources: [resistorPage],
                source_kind: 'datasheet',
                confidence: 'high',
                // The datasheet and a distributor page disagree; Research kept both.
                alternatives: [
                  {
                    value: '10.2 kΩ',
                    sources: [resistorListing],
                    source_kind: 'distributor_page',
                    confidence: 'medium',
                  },
                ],
                chosen_because: 'Using the datasheet.',
              },
            ],
            manufacturer: {
              company: {
                choice: 'existing',
                reference: yageo,
                sources: [resistorPage],
                confidence: 'high',
              },
              mpn: 'RC0603FR-0710KL',
              sources: [resistorPage],
              confidence: 'high',
            },
          },
        },
      ],
      questions: [],
      session_state: 'running',
      latest_status: { text: 'Checking the resistor datasheet', at: '2026-11-06T09:06:00.000Z' },
    },
    {
      id: id('7', 4),
      ...attempt(4, 'running'),
      subject_id: id('5', 3),
      stage: 'research',
      session_state: 'running',
      latest_status: { text: 'Reading the capacitor listing', at: '2026-11-06T09:07:00.000Z' },
      proposals: [
        {
          id: id('8', 9),
          message_id: id('8', 10),
          currentness: { state: 'current' },
          // InvenTree couldn't be searched when this was proposed.
          category_check: 'unchecked',
          tag_checks: ['name_exists', 'checked', 'unchecked'],
          value: {
            schema_version: 'research/1',
            subject_id: id('5', 3),
            summary: 'GCT 100 nF MLCC on a reel.',
            sources: [batchNote, capacitorPage],
            relies_on: { fields: ['research'], sources: [batchNote] },
            category: {
              choice: 'proposed_new',
              name: 'MLCC capacitors',
              reason: 'The listing says MLCC.',
              sources: [capacitorPage],
              confidence: 'medium',
            },
            parameters: [
              {
                name: 'Voltage',
                value: '50 V',
                template: null,
                category_mapping: null,
                sources: [capacitorPage],
                confidence: 'medium',
              },
            ],
            manufacturer: {
              company: {
                choice: 'proposed_new',
                name: 'GCT',
                reason: 'The listing names GCT.',
                sources: [capacitorPage],
                confidence: 'medium',
              },
              mpn: 'CL21B104KBCNNNC',
              sources: [capacitorPage],
              confidence: 'medium',
            },
            tags: [
              { name: 'Surface mount', sources: [capacitorPage], confidence: 'high' },
              {
                name: 'Decoupling',
                sources: [batchNote],
                confidence: 'medium',
                reason: 'A common use of this value.',
              },
              { name: 'Bench stock', sources: [batchNote], confidence: 'low' },
            ],
          },
        },
      ],
      questions: [],
    },
    // The crystals' typed outputs: Examine's identity with its estimate, Research's Part values.
    {
      id: id('7', 2),
      ...attempt(2, 'ready'),
      subject_id: id('5', 6),
      stage: 'examine',
      proposals: [
        {
          id: id('8', 3),
          message_id: id('8', 4),
          currentness: { state: 'current' },
          value: {
            schema_version: 'examine-identity/2',
            subject_id: id('5', 6),
            summary: 'HC-49/S crystals marked 16.000.',
            sources: [trayPhoto],
            relies_on: { fields: ['identity'], sources: [traySet, trayReading] },
            markings: [{ observation_id: id('b', 1), text: ['16.000', 'KDS 3K'] }],
            candidates: [{ type: 'HC-49/S', confidence: 'medium', sources: [trayReference] }],
          },
        },
        {
          id: id('8', 7),
          message_id: id('8', 8),
          currentness: { state: 'current' },
          value: {
            schema_version: 'examine-facts/1',
            subject_id: id('5', 6),
            summary: 'Forty crystals in the tray.',
            sources: [trayPhoto],
            relies_on: { fields: ['quantity'], sources: [traySet, trayReading] },
            quantity: {
              value: '40',
              basis: 'Two rows of 20 in the tray.',
              confidence: 'medium',
              sources: [trayReference],
            },
          },
        },
      ],
      questions: [],
    },
    {
      id: id('7', 3),
      ...attempt(3, 'ready'),
      subject_id: id('5', 6),
      stage: 'research',
      proposals: [
        {
          id: id('8', 5),
          message_id: id('8', 6),
          currentness: { state: 'current' },
          value: {
            schema_version: 'research/1',
            subject_id: id('5', 6),
            summary: 'KDS HC-49/S 16 MHz quartz crystal.',
            sources: [trayPhoto, crystalPage],
            relies_on: { fields: ['research'], sources: [trayPhoto, traySet] },
            name: {
              text: '16 MHz crystal HC-49/S',
              sources: [trayPhoto],
              source_kind: 'label',
              confidence: 'high',
            },
            category: {
              choice: 'existing',
              reference: crystals,
              sources: [crystalPage],
              confidence: 'high',
            },
            description: {
              text: '16 MHz quartz crystal, HC-49/S, 18 pF load',
              sources: [crystalPage],
              confidence: 'high',
            },
            parameters: [
              {
                name: 'Frequency',
                value: '16 MHz',
                template: frequency,
                category_mapping: crystalsFrequency,
                sources: [crystalPage],
                source_kind: 'datasheet',
                confidence: 'high',
                pages: [1],
              },
            ],
          },
        },
      ],
      questions: [],
    },
  ],
})

function apply(change: CaptureEditDto['change']) {
  let parts = current.parts
  if (change.kind === 'record') {
    const { specs } = applyRecordChange(current, change)
    parts = parts.map((item) =>
      specs.has(item.id)
        ? { ...item, choice: { mode: 'create', spec: specs.get(item.id)! } }
        : item,
    )
  } else if (change.kind === 'part' && change.choice) {
    parts = parts.map((item) =>
      item.id === change.id ? { ...item, choice: change.choice! } : item,
    )
  }
  let lots = current.lots
  if (change.kind === 'start_part') {
    const started = id('a', parts.length + 1)
    parts = [
      ...parts,
      {
        id: started,
        label: change.label,
        revision: '1',
        choice: { mode: 'create', spec: change.spec },
      },
    ]
    lots = lots.map((item) =>
      change.lot_ids.includes(item.id) ? { ...item, part_subject_id: started } : item,
    )
  } else if (change.kind === 'lot') {
    lots = lots.map((item) =>
      item.id === change.id
        ? {
            ...item,
            ...(change.label ? { label: change.label } : {}),
            ...(change.quantity ? { quantity: change.quantity } : {}),
          }
        : item,
    )
  }
  current = { ...current, parts, lots, revision: String(Number(current.revision) + 1) }
  return current
}

/** The fixture InvenTree's categories, most of which the batch hasn't read. */
const inventreeCategories = [
  category('81', 'Resistors'),
  category('82', 'Capacitors'),
  category('83', 'Diodes'),
  category('85', 'Capacitors/Ceramic capacitors'),
  category('84', 'Crystals'),
  category('90', 'Integrated circuits', true),
  category('91', 'Integrated circuits/Memory'),
  category('92', 'Integrated circuits/Voltage regulators'),
  category('95', 'Modules', true),
  category('96', 'Modules/Memory'),
]

const capture = pageClient(captureClient, {
  read: async () => current,
  edit: async (_id, request) => apply(request.change),
  answerField: async () => {
    throw new Error('fixture answers are disabled')
  },
  observe: async (_id, { model, pk }) => {
    const found = inventreeCategories.find((item) => item.pk === pk)
    if (model !== 'category' || !found) {
      throw new Error('fixture target reads are disabled')
    }
    const observation = {
      id: id('9', current.observations.length + 1),
      model: 'category' as const,
      pk,
      target_context_id: scope.targetContextId,
      label: found.name,
      path: found.path,
      structural: found.structural,
      observed_at: '2026-11-06T09:10:00Z',
      mapping: { kind: 'category' as const },
    }
    current = { ...current, observations: [...current.observations, observation] }
    return observation
  },
  list: async () => ({ batches: [], truncated: false }),
  create: async () => current,
})
/** The fixture's InvenTree: each mapped record's current values, as the target would return them. */
const records = pageClient(recordsClient, {
  read: async () =>
    projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: current,
      processing,
      lotGroups: null,
    }),
  existingLookup: async (_batchId, body) => {
    const mapped = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: current,
      processing,
      lotGroups: null,
    }).records.filter((record) => record.mapped && body.keys.includes(record.key))
    return {
      target_context_id: current.target_context_id,
      records: mapped.map((record) => ({
        key: record.key,
        status: 'found' as const,
        fields: [
          { name: 'name', value: record.label },
          {
            name: 'description',
            value: record.type === 'company' ? 'Stocked supplier since 2024' : null,
          },
        ],
      })),
      truncated: false,
    }
  },
})

const unsupported = async () => {
  throw new Error('fixture commands are disabled')
}

const manual = pageClient(manualClient, {
  workspace: async () => ({
    batch_id: batchId,
    revision: current.revision,
    supported: true,
    capability: 'owned-fake-effects/5',
    lots: current.lots.map((item) => ({ lot_id: item.id, reviewed: false, issues: [] })),
    runs: [],
    preparations: [],
    preparations_truncated: false,
    cursor: current.cursor,
  }),
  activity: async () => ({ runs: [], truncated: false }),
  review: unsupported,
  prepare: unsupported,
  approve: unsupported,
  run: unsupported,
  start: unsupported,
  cancel: unsupported,
  recover: unsupported,
  attachRecordFiles: unsupported,
  stopRecordFiles: unsupported,
  recordByHand: unsupported,
})
const noSteps = {
  questions: 0,
  failed: 0,
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  ready_lots: 0,
}
const attention: BatchAttentionDto = {
  batch_id: batchId,
  revision: '7',
  processing: {
    questions: 0,
    failed: 0,
    running: 0,
    lots: 0,
    paused: false,
    steps: { examine: noSteps, research: noSteps, images: noSteps },
  },
  review: {
    to_check: 5,
    changed_after_review: 0,
    needs_answer: 0,
    to_decide: 1,
    records: projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: current,
      processing,
      lotGroups: null,
    }).records.length,
  },
  changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [],
  items_truncated: false,
}

// Ask sends to the session working on the record; the fixture accepts every message.
const sessions = pageClient(processingClient, {
  read: async () => processing,
  chat: async () => ({ item_id: id('f', 1), seq: '1' }),
  start: unsupported,
  cancel: unsupported,
  answer: unsupported,
})

/** Examine's records for the tray and the batch they were published in, for the server's checks. */
export function proofExamined() {
  return {
    batch: current,
    proposals: processing.jobs.flatMap((job) => job.proposals),
  }
}

export function RecordsProof() {
  const route = useHashRoute(`${batchId}/review/records`)
  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Masthead breadcrumb={[{ label: 'Batches', href: '#' }, { label: current.title }]} />
      <Main>
        <ApiClientsProvider
          value={{
            processing: sessions,
            attention: pageClient(attentionClient, { read: async () => attention }),
            records,
            catalogue: pageClient(catalogueClient, categoryCatalogue(inventreeCategories, current)),
          }}
        >
          <Batch
            id={batchId}
            route={route}
            client={capture}
            manual={manual}
            onDirtyChange={() => {}}
          />
        </ApiClientsProvider>
      </Main>
    </ServerStateProvider>
  )
}
