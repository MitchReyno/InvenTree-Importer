import { validate, type StageProposalDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'

const digest = 'a'.repeat(64)
const confidence = 'high' as const
const lot = testId('a', 1)

let last = 0
/** A new id each time, so every place a source is named can be told apart. */
const next = () => testId('b', (last += 1))
const note = () => ({ kind: 'note' as const, note_id: next(), text_sha256: digest })
const file = () => ({
  kind: 'media_version' as const,
  evidence_id: next(),
  version_id: next(),
  sha256: digest,
})
const observation = () => ({
  kind: 'evidence_observation' as const,
  evidence_observation_id: next(),
  revision: '3',
})
const item = () => ({ kind: 'inbox_item' as const, inbox_item_id: next() })
const page = { kind: 'web_page' as const, url: 'https://example.com/part' }
const cited = () => [note(), file()]
const view = () => ({
  version: 'bench-intake-view/2' as const,
  source_version_id: next(),
  source_digest: digest,
  page: 1,
  page_width: 100,
  page_height: 100,
  view: {
    region: { x: 0, y: 0, width: 50, height: 50 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  },
  light: {
    white_balance: false,
    contrast_clip_permille: null,
    gamma_thousandths: null,
    sharpen: false,
  },
})

/** What a proposal relies on: one source of every kind, and what its values refer to. */
function reliance(field: 'identity' | 'quantity', extra: object[] = []) {
  return {
    fields: [field],
    sources: [
      note(),
      file(),
      observation(),
      { kind: 'observation_set', lot_id: next(), version: '9007199254740993' },
      item(),
      { kind: 'proposal', proposal_id: next() },
      ...extra,
    ],
  }
}

/** An Examine value's sources, one of each kind it may refer to, and the relied-on entries they refer to. */
function references() {
  const entries: object[] = []
  const refer = () => {
    const [given, photo, seen, told] = [note(), file(), observation(), item()]
    entries.push(given, photo, seen, told)
    return [
      { kind: given.kind, note_id: given.note_id },
      { kind: photo.kind, version_id: photo.version_id },
      { kind: seen.kind, evidence_observation_id: seen.evidence_observation_id },
      told,
    ]
  }
  return { entries, refer }
}

const notes = () => [{ kind: 'alias', text: 'Same part', sources: cited() }]

function identity() {
  const { entries, refer } = references()
  return {
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'A bag of diodes.',
    sources: cited(),
    markings: [
      { observation_id: next(), text: ['1N4148'] },
      { observation_id: next(), text: ['TI'] },
    ],
    candidates: [{ mpn: '1N4148', confidence, sources: refer() }],
    maker: { name: 'TI', method: 'text', confidence, sources: refer() },
    nsn: { value: '5961-00-123-4567', confidence, sources: refer() },
    match_notes: notes(),
    relies_on: reliance('identity', entries),
  }
}

function facts() {
  const { entries, refer } = references()
  const fact = (value: unknown) => ({
    value,
    confidence,
    sources: refer(),
    alternatives: [{ value, confidence, sources: refer() }],
  })
  return {
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Ten diodes.',
    sources: cited(),
    quantity: { ...fact('10'), basis: 'Counted.' },
    packaging: fact({ kind: 'Bag', seal: 'sealed' }),
    date_code: fact('2318'),
    condition: fact('new'),
    nos_signals: fact(['Old stock label']),
    relies_on: reliance('quantity', entries),
  }
}

function amendment() {
  return {
    schema_version: 'research-identity/1',
    subject_id: lot,
    summary: 'Resolved.',
    sources: [...cited(), page],
    resolution: 'resolved',
    mpn: 'LM358',
    mpn_evidence: { confidence, sources: cited() },
    manufacturer: 'Texas Instruments',
    manufacturer_evidence: { confidence, sources: cited() },
    aliases: [{ value: 'A', kind: 'ipn', confidence, sources: cited() }],
    cross_references: [{ mpn: 'B', relation: 'equivalent', confidence, sources: cited() }],
    match_notes: notes(),
    relies_on: reliance('identity'),
  }
}

function research() {
  const value = () => ({
    text: 'Value',
    confidence,
    sources: cited(),
    alternatives: [{ value: 'Other', confidence, sources: cited() }],
  })
  const chosen = () => ({
    choice: 'proposed_new',
    name: 'New',
    reason: 'None fits.',
    confidence,
    sources: cited(),
  })
  return {
    schema_version: 'research/1',
    subject_id: lot,
    summary: 'Found.',
    sources: [...cited(), page],
    category: chosen(),
    name: value(),
    type: value(),
    description: value(),
    manufacturer: {
      mpn: 'LM358',
      company: chosen(),
      confidence,
      sources: cited(),
      alternatives: [{ value: 'Other', confidence, sources: cited() }],
    },
    parameters: [
      {
        name: 'Voltage',
        value: '5 V',
        template: null,
        category_mapping: null,
        confidence,
        sources: cited(),
        alternatives: [{ value: '3 V', confidence, sources: cited() }],
      },
    ],
    datasheet: { version: file(), sources: [...cited(), page] },
    conflicts: [{ field: 'name', values: ['a', 'b'], sources: cited() }],
    tags: [{ name: 'SMD', confidence, sources: cited() }],
    match_notes: notes(),
    relies_on: reliance('identity'),
  }
}

function images() {
  return {
    schema_version: 'images/1',
    subject_id: lot,
    summary: 'One photo.',
    sources: cited(),
    images: [{ role: 'part_image', recipe: view() }],
    relies_on: reliance('identity'),
  }
}

/**
 * One output of each kind, naming a source in every place its contract allows, each with an id of
 * its own. Only an Examine value repeats one: it refers to an entry its output relies on.
 */
export function proposalsNamingSources(): StageProposalDto[] {
  const proposals = [identity(), facts(), amendment(), research(), images()]
  for (const proposal of proposals) {
    validate('StageProposal', proposal)
  }
  return proposals as StageProposalDto[]
}
