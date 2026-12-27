import {
  datasheetAdvice,
  DEFAULT_DECISION_SETTINGS,
  fetchedCopiesOf,
  INVENTREE_UPLOAD_LIMIT_BYTES,
  largeVersionsOf,
  mediaKindsOf,
  projectRecords,
  validate,
  WITHOUT_DATASHEET,
  type BatchRecordDto,
  type MediaSnapshotDto,
  type RecordsInput,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, test, vi } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import type { ManualConfig } from './authority.service.ts'
import type { ManualMaterial } from './model.ts'
import { stageScope, type StageFacts } from './stage-plan.service.ts'

vi.mock(import('#/media/read.service.ts'), () => ({ mediaSnapshot: vi.fn() }))
vi.mock(import('#/media/image-selections/image-selections.service.ts'), () => ({
  currentImageSelections: async () => [],
}))

const BATCH = testId('b', 1)
const LOTS = [testId('a', 1), testId('a', 2)] as const
const PART = testId('a', 11)
const PK = '12'

/** What a lot's Research can hold: `research/1` needs only a datasheet's sources. */
const GIVEN = ['nothing', 'neither', 'address', 'file', 'both', 'photo'] as const
type Given = (typeof GIVEN)[number]

const COPIES = ['none', 'preparing', 'usable', 'large', 'unusable'] as const
type Copy = (typeof COPIES)[number]

type Large = readonly [boolean, boolean]
const SIZES: readonly Large[] = [
  [false, false],
  [true, false],
  [true, true],
]

/** An existing Part to fill, a new one, or lots with no Part yet, which can't be prepared. */
type PartState = 'fill' | 'new' | 'none'

interface Case {
  given: readonly [Given, Given]
  copies: readonly [Copy, Copy]
  large: Large
  part: PartState
}

function everyCase(parts: readonly PartState[]): Case[] {
  return parts.flatMap((part) =>
    SIZES.flatMap((large) =>
      COPIES.flatMap((copy, index) =>
        GIVEN.flatMap((first) =>
          GIVEN.map((second) => ({
            given: [first, second] as const,
            // The second lot's address has a copy in another state, so naming the wrong one shows.
            copies: [copy, COPIES[(index + 1) % COPIES.length]!] as const,
            large,
            part,
          })),
        ),
      ),
    ),
  )
}

const urlOf = (lot: number) => `https://maker.example/${lot}.pdf`
/** A file of the lot's in the batch, as a proposal cites it. */
function fileOf(lot: number, kind: 'file' | 'photo' | 'copy') {
  const n = lot * 10 + ['file', 'photo', 'copy'].indexOf(kind) + 1
  return {
    kind: 'media_version',
    evidence_id: testId('9', n),
    version_id: testId('c', n),
    sha256: 'a'.repeat(64),
  }
}
const PAGE = { kind: 'web_page', url: 'https://maker.example/mcu' }

function datasheetOf(given: Given, lot: number) {
  const url = given === 'address' || given === 'both' ? { url: urlOf(lot) } : {}
  const named = given === 'photo' ? 'photo' : given === 'file' || given === 'both' ? 'file' : null
  return given === 'nothing'
    ? undefined
    : { ...url, ...(named ? { version: fileOf(lot, named) } : {}), sources: [PAGE] }
}

function mediaOf({ copies, large }: Case) {
  const item = (
    file: ReturnType<typeof fileOf>,
    media_type: string,
    over: boolean,
    more: object = {},
  ) => ({
    id: file.evidence_id,
    versions: [
      {
        id: file.version_id,
        kind: 'original',
        media_type,
        state: 'ready',
        byte_size: String(INVENTREE_UPLOAD_LIMIT_BYTES + (over ? 1 : 0)),
        ...more,
      },
    ],
  })
  const evidence = LOTS.flatMap((_, lot) => {
    const copy = copies[lot]!
    const state = { preparing: 'queued', unusable: 'encrypted' }[copy as string] ?? 'ready'
    const kept = item(fileOf(lot, 'copy'), 'application/pdf', copy === 'large', { state })
    const from = { url: urlOf(lot), fetched_at: '2026-12-01T00:00:00.000Z' }
    return [
      item(fileOf(lot, 'file'), 'application/pdf', large[lot]!),
      item(fileOf(lot, 'photo'), 'image/jpeg', false),
      ...(copy === 'none' ? [] : [{ ...kept, fetched_from: from }]),
    ]
  })
  return { evidence, attachments: [] } as unknown as MediaSnapshotDto
}

const research = (lot: number, datasheet: object | undefined) => ({
  schema_version: 'research/1',
  subject_id: LOTS[lot],
  summary: 'Research looked for the datasheet.',
  name: { text: 'MCU', sources: [PAGE], confidence: 'high', source_kind: 'manufacturer_page' },
  sources: [PAGE],
  relies_on: {
    fields: ['identity'],
    sources: [{ kind: 'observation_set', lot_id: LOTS[lot], version: '1' }],
  },
  ...(datasheet ? { datasheet } : {}),
})

const category = { model: 'category', pk: '81', observation_id: testId('d', 1) }
const spec = { name: 'MCU', category, parameters: [], manufacturer: null, supplier: null, tags: [] }

/** The records of the Part, or of the lots with none. */
function recordsOf({ given, part }: Case, media: MediaSnapshotDto) {
  const capture = {
    id: BATCH,
    revision: '1',
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: (part === 'none' ? [] : [PART]).map((id) => ({
      id,
      label: 'MCU',
      revision: '1',
      choice:
        part === 'new'
          ? { mode: 'create', spec }
          : { mode: 'set', value: { model: 'part', pk: PK, observation_id: testId('d', 2) } },
    })),
    lots: LOTS.map((id) => ({
      id,
      label: 'Tube',
      revision: '1',
      origin: 'agent',
      evidence_observation_ids: [],
      part_subject_id: part === 'none' ? null : PART,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    })),
    notes: [],
    observations: [],
  }
  const candidate = {
    kind: 'part',
    part: { pk: PK, name: 'MCU', has_image: true },
    verdict: 'exact',
    matched_by: [],
    missing: [{ kind: 'datasheet' }],
    parameters_known: true,
    stock: [],
  }
  const lots = LOTS.map((lot_id) => ({
    lot_id,
    identity: { kind: 'examine', proposal_id: testId('f', 9) },
    state: 'decided',
    outcome: {
      revision: '1',
      basis: { kind: 'decision', decision: part === 'fill' ? 'fill_gaps' : 'new_part' },
    },
    ...(part === 'fill' ? { target: { part_pk: PK, name: 'MCU' } } : {}),
    candidates: part === 'fill' ? [candidate] : [],
    waits: [],
    keys: [],
  }))
  const jobs = LOTS.map((subject_id, lot) => ({
    id: testId('e', lot + 1),
    subject_id,
    stage: 'research',
    state: 'ready',
    questions: [],
    proposals: [
      {
        id: testId('f', lot + 1),
        value: research(lot, datasheetOf(given[lot]!, lot)),
        currentness: { state: 'current' },
      },
    ],
  }))
  const { records } = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture,
    processing: { batch_id: BATCH, jobs, pipeline: 'match' },
    match: { batch_id: BATCH, capture_revision: '1', pipeline: 'match', lots, questions: [] },
    lotGroups: null,
    stageEffects: true,
    fetchedCopies: fetchedCopiesOf(media),
    largeVersions: largeVersionsOf(media),
    mediaKinds: mediaKindsOf(media),
  } as unknown as RecordsInput)
  return records.filter((record) => record.type === 'part')
}

/** What preparing both lots says of the datasheet, by lot. */
async function blocksOf({ given, part }: Case, media: MediaSnapshotDto) {
  vi.mocked(mediaSnapshot).mockResolvedValue(media)
  const { pool } = fakePool([
    {
      match: 'public.processing_proposal_match',
      reply: ([lotId]) => {
        const lot = LOTS.indexOf(lotId as never)
        const bytes = Buffer.from(canonicalRecord(research(lot, datasheetOf(given[lot]!, lot))))
        return [{ value_bytes: bytes, value_digest: sha256(bytes) }]
      },
    },
  ])
  const target = {
    pk: PK,
    image: 'present',
    datasheet: 'absent',
    parameters: { state: 'known', missing: [] },
  }
  const facts = {
    decision: part === 'new' ? 'new_part' : 'fill_gaps',
    target: part === 'new' ? null : target,
    outcome_revision: '1',
    identity_revision: '1',
  } as unknown as StageFacts
  const operation = logicalEffectKey(PART, 'create_part')
  const { issues } = await stageScope(
    pool as unknown as PoolClient,
    { mediaEnabled: true } as ManualConfig,
    {
      id: BATCH,
      observations: [],
      lots: LOTS.map((id) => ({ id, part_subject_id: PART })),
    } as never,
    {
      mediaInputs: new Map(),
      partAttachments: new Map(),
      partChanges: new Map(),
      effects: LOTS.map((lot_id) => ({
        lot_id,
        part_id: part === 'new' ? null : PK,
        part_operation_key: operation,
      })),
    } as unknown as ManualMaterial,
    part === 'new' ? [{ subjectId: PART, prior: null, spec } as unknown as PartBinding] : [],
    new Map(LOTS.map((lot) => [lot, facts])),
    true,
    { placesDatasheets: true },
  )
  return new Map(
    issues
      .filter(({ code }) => code === 'datasheet_file_required')
      .map(({ lot_id, message }) => [lot_id, message]),
  )
}

/** The file, else the address, else neither, worked out apart from the code under test. */
function named({ given, large }: Pick<Case, 'given' | 'large'>) {
  const files = given.flatMap((from, lot) => (from === 'file' || from === 'both' ? [lot] : []))
  if (files.length) {
    return files.some((lot) => !large[lot]) ? 'file' : 'large file'
  }
  const address = given.indexOf('address')
  if (address >= 0) {
    return `address ${address}`
  }
  return given.some((from) => from !== 'nothing') ? 'neither' : 'nothing'
}

describe('stage-plan.service on a datasheet Research found', () => {
  test('each Research the cases give is one the contract takes', () => {
    for (const given of GIVEN) {
      validate('ResearchV1', research(1, datasheetOf(given, 1)))
    }
  })

  /** The block's words as the record gives them, where the button is on the page. */
  const onRecord = (text: string) => text.replace('on the Part’s record', 'on this record')

  test('the block, the fill and the record name the same one, with only what the app offers', async () => {
    const seen = new Set<string>()
    for (const item of everyCase(['fill', 'new'])) {
      const name = JSON.stringify(item)
      const media = mediaOf(item)
      const [record] = recordsOf(item, media) as [BatchRecordDto]
      const blocks = await blocksOf(item, media)
      const what = named(item)
      const offer = record.datasheet_fetch

      // Each lot whose own Research found one is asked, all in the same words.
      const asked = LOTS.filter((_, lot) => item.given[lot] !== 'nothing')
      assert.deepEqual([...blocks.keys()], asked, name)
      const [text, ...others] = new Set(blocks.values())
      assert.isEmpty(others, name)

      const fill = record.fills?.find(({ kind }) => kind === 'datasheet')
      assert.strictEqual(fill !== undefined, item.part === 'fill', name)
      if (text === undefined) {
        assert.isUndefined(offer, name)
        assert.notMatch(fill?.detail ?? '', /Research|fetch/i, name)
        continue
      }
      seen.add(text)
      assert.isAtMost(text.length, 256, name)
      if (fill) {
        assert.strictEqual(fill.detail, onRecord(text), name)
        assert.strictEqual(fill.state === 'needs_confirmation', what.endsWith('file'), name)
      }

      // The record offers the address named, and its page's text beside it is the block's.
      const lot = what.startsWith('address') ? Number(what.at(-1)) : undefined
      assert.strictEqual(offer?.url, lot === undefined ? undefined : urlOf(lot), name)
      if (offer) {
        const shown = datasheetAdvice({ kind: 'address', fetch: offer }, { readOn: 'record' })
        assert.strictEqual(`${shown} ${WITHOUT_DATASHEET}`, onRecord(text), name)
      }

      const copy = lot === undefined ? undefined : item.copies[lot]
      assert.strictEqual(
        /Use Fetch PDF|Fetch it again/.test(text),
        /none|unusable/.test(copy ?? ''),
        name,
      )
      assert.strictEqual(text.includes('was fetched'), copy !== undefined && copy !== 'none', name)
      assert.strictEqual(text.includes('this batch’s files'), what.endsWith('file'), name)
      assert.strictEqual(text.includes('no PDF or web address'), what === 'neither', name)
      // A whole file is offered only where InvenTree takes it, and cutting only where there is one.
      const whole = what === 'file' || copy === 'usable'
      const large = what === 'large file' || copy === 'large'
      assert.strictEqual(text.includes('Choose it, or pages cut from it'), whole, name)
      assert.strictEqual(text.includes('Cut out the pages'), large, name)
    }
    assert.strictEqual(seen.size, 8)
  })

  test('a lot with no Part yet is offered only its own address, whatever another lot has', () => {
    for (const item of everyCase(['none'])) {
      const records = recordsOf(item, mediaOf(item))
      assert.lengthOf(records, 2)
      for (const [lot, { datasheet_fetch: offer }] of records.entries()) {
        const name = `${JSON.stringify(item)} lot ${lot}`
        const what = named({ ...item, given: [item.given[lot]!, 'nothing'] })
        assert.strictEqual(offer?.url, what === 'address 0' ? urlOf(lot) : undefined, name)
        const text =
          offer &&
          datasheetAdvice({ kind: 'address', fetch: offer }, { hasPart: false, readOn: 'record' })
        assert.match(text ?? 'confirm the Part', /confirm the Part/i, name)
      }
    }
  })
})
