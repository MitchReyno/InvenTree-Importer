import { OPERATOR_LOT } from './testing/index.ts'
import { assert, test } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `7c3e1d04-92ab-4f6e-b81d-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const note = {
  kind: 'note',
  source: 'human',
  note_id: id(1),
  subject_id: null,
  evidence_id: id(6),
  group_id: null,
  text: 'Reel of 5000.',
  text_sha256: digest('a'),
  actor_id: id(2),
  created_at: '2026-11-25T01:02:03.000Z',
}
const correction = {
  kind: 'correction',
  source: 'human',
  observation_id: id(3),
  lot_id: id(4),
  before: { markings: ['16.000 ECS'] },
  after: { markings: ['16.000 ECS 2338'] },
  earlier_known: true,
  actor_id: id(2),
  corrected_at: '2026-11-25T01:02:04.000Z',
  revision: '9007199254740993',
}
const sections = [
  { name: 'batch', count: 0 },
  { name: 'human', count: 2 },
  { name: 'asked', count: 0 },
  { name: 'evidence', count: 0 },
  { name: 'match', count: 0 },
  { name: 'identity', count: 0 },
  { name: 'observations', count: 0 },
  { name: 'vocabulary', count: 0 },
]
const sealedBrief = {
  schema_version: 'bench-intake-brief/1',
  stage: 'research',
  lot_id: id(4),
  revision: '12',
  sections,
  sha256: digest('b'),
  pages: [
    { index: 1, sha256: digest('c'), entry_count: 1, entries: [note] },
    // A page kept outside the manifest carries only its digest.
    { index: 2, sha256: digest('d'), entry_count: 1 },
  ],
}
const lotScope = {
  stage: 'research',
  subject_id: id(4),
  subject: {
    ...OPERATOR_LOT,
    id: id(4),
    label: 'Crystal',
    revision: '2',
    contribution_key: id(5),
    part_subject_id: null,
    quantity: { mode: 'unset' },
    location: { mode: 'unset' },
  },
  linked_part: null,
  match: { outcome: null, mode: { stage: 'research', mode: 'full' } },
}
const input = {
  schema_version: 'bench-intake-input/7',
  session_route: 'local',
  batch_id: id(50),
  source_id: id(51),
  capture_revision: '12',
  defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
  notes: [],
  observations: [],
  profile_id: 'synthetic-session/1',
  instruction_version: 'synthetic-session/1',
  instruction_sha256: digest('e'),
  tool_profile_version: 'native-session-stage-tools/1',
  media: { manifest: '{}', sha256: digest('f') },
  agent: null,
  settings_revision: null,
  pinned_proposal_ids: [],
  web: { public_pages: false, prefer_datasheets: false },
  stage_instructions_sha256: digest('9'),
  brief: sealedBrief,
  ...lotScope,
}
const { match: _match, ...withoutMatch } = input
const leadInput = {
  ...withoutMatch,
  stage: 'examine',
  subject_id: null,
  subject: null,
  linked_part: null,
  brief: { ...sealedBrief, stage: 'examine', lot_id: null },
}
const imagesInput = {
  ...input,
  stage: 'images',
  brief: { ...sealedBrief, stage: 'images' },
  match: { outcome: null, mode: { stage: 'images', mode: 'full' } },
}

test('input /7 seals the stage pack digest, the stage tool profile and the brief', () => {
  validate('ProcessingInputV7', input)
  validate('ProcessingInputV7', leadInput)
  const { stage_instructions_sha256: _pack, ...withoutPack } = input
  assert.throws(() => validate('ProcessingInputV7', withoutPack))
  const { brief: _brief, ...withoutBrief } = input
  assert.throws(() => validate('ProcessingInputV7', withoutBrief))
  // There is no Inventory session, and only the stage tool profile.
  assert.throws(() => validate('ProcessingInputV7', { ...input, stage: 'inventory' }))
  assert.throws(() =>
    validate('ProcessingInputV7', { ...input, tool_profile_version: 'native-session-tools/1' }),
  )
  assert.throws(() => validate('ProcessingInputV7', { ...input, profile_id: 'shared-vm-agent/3' }))
})

test('a host /7 input runs on the local route with a provider selection', () => {
  const host = {
    profile_id: 'native-agent/3',
    instruction_version: 'native-agent/3',
    agent: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
    settings_revision: '1',
  }
  for (const scope of [input, leadInput]) {
    const sealed = { ...scope, ...host }
    validate('ProcessingInputV7', sealed)
    for (const change of [
      { agent: null },
      { settings_revision: null },
      { session_route: 'bridge' },
      { instruction_version: 'shared-vm-agent/4' },
    ]) {
      assert.throws(() => validate('ProcessingInputV7', { ...sealed, ...change }))
    }
  }
})

test('a /7 Research or Images input seals its Match outcome and mode; the Examine lead has none', () => {
  validate('ProcessingInputV7', input)
  validate('ProcessingInputV7', imagesInput)
  validate('ProcessingInputV7', leadInput)
  assert.throws(() => validate('ProcessingInputV7', withoutMatch), /invalid_contract/)
  const { match: _imagesMatch, ...imagesWithoutMatch } = imagesInput
  assert.throws(() => validate('ProcessingInputV7', imagesWithoutMatch), /invalid_contract/)
  assert.throws(
    () => validate('ProcessingInputV7', { ...leadInput, match: input.match }),
    /invalid_contract/,
  )
})

test('a /7 input seals both web settings', () => {
  for (const sealedInput of [input, leadInput]) {
    validate('ProcessingInputV7', sealedInput)
    const { web: _web, ...withoutWeb } = sealedInput
    assert.throws(() => validate('ProcessingInputV7', withoutWeb), /invalid_contract/)
    assert.throws(
      () => validate('ProcessingInputV7', { ...sealedInput, web: { public_pages: false } }),
      /invalid_contract/,
    )
  }
})

test('human facts in a brief say they are human; a correction may not know its earlier reading', () => {
  validate('SessionBrief', {
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: id(4),
    revision: '12',
    sections,
    entries: [note, correction],
  })
  validate('BriefPage', {
    schema_version: 'bench-intake-brief-page/1',
    index: 2,
    entries: [
      {
        ...correction,
        before: null,
        earlier_known: false,
        actor_id: null,
        corrected_at: null,
        revision: null,
      },
    ],
  })
  assert.throws(() =>
    validate('BriefPage', {
      schema_version: 'bench-intake-brief-page/1',
      index: 1,
      entries: [{ ...note, source: 'agent' }],
    }),
  )
  assert.throws(() =>
    validate('BriefPage', {
      schema_version: 'bench-intake-brief-page/1',
      index: 65,
      entries: [],
    }),
  )
})

test('a brief read names a lot, and pages by a token or the sealed revision', () => {
  validate('SessionReadLotArgs', { lot_id: id(4) })
  validate('SessionReadLotArgs', { lot_id: id(4), revision: '12' })
  validate('SessionReadLotArgs', { lot_id: id(4), page_token: 'eyJhIjoxfQ' })
  validate('SessionReadBriefBatchArgs', {})
  validate('SessionReadBriefBatchArgs', { page_token: 'eyJhIjoxfQ' })
  assert.throws(() => validate('SessionReadLotArgs', {}))
  assert.throws(() => validate('SessionReadLotArgs', { lot_id: id(4), page_token: 'a b' }))
  assert.throws(() => validate('SessionReadBriefBatchArgs', { lot_id: id(4) }))
  validate('SessionBriefPage', {
    view: 'current',
    stage: 'research',
    lot_id: id(4),
    revision: '12',
    sha256: digest('b'),
    sections,
    page: 1,
    page_count: 2,
    entries: [note],
    next_page_token: 'eyJhIjoxfQ',
    newer: { revision: '13' },
  })
})

test('input /7 also seals the stage profile shared-vm-agent/4 with its provider selection', () => {
  const selection = { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' }
  const stageProfile = {
    ...input,
    profile_id: 'shared-vm-agent/4',
    session_route: 'bridge',
    instruction_version: 'shared-vm-agent/4',
    agent: selection,
    settings_revision: '3',
    web: { public_pages: false, prefer_datasheets: false },
  }
  validate('ProcessingInputV7', stageProfile)
  assert.throws(() => validate('ProcessingInputV7', { ...stageProfile, session_route: 'local' }))
  assert.throws(() => validate('ProcessingInputV7', { ...input, session_route: 'bridge' }))
  // The stage profile always seals a provider; the synthetic one never does.
  assert.throws(() =>
    validate('ProcessingInputV7', { ...stageProfile, agent: null, settings_revision: null }),
  )
  assert.throws(() => validate('ProcessingInputV7', { ...input, agent: selection }))
  assert.throws(() =>
    validate('ProcessingInputV7', { ...stageProfile, instruction_version: 'synthetic-session/1' }),
  )
})

test('a vocabulary entry cites a catalogue observation the brief can reference', () => {
  const entry = {
    kind: 'vocabulary',
    reference: { observation_id: id(60), target_context_id: id(61), model: 'company', pk: '7' },
    label: 'Diodes Incorporated',
    mapping: { kind: 'company', manufacturer: true, supplier: false },
  }
  validate('SessionBrief', {
    schema_version: 'bench-intake-brief/1',
    stage: 'research',
    lot_id: id(4),
    revision: '12',
    sections: sections.map((section) =>
      section.name === 'vocabulary' ? { ...section, count: 1 } : section,
    ),
    entries: [entry],
  })
  const { mapping: _mapping, ...unmapped } = entry
  validate('BriefPage', {
    schema_version: 'bench-intake-brief-page/1',
    index: 1,
    entries: [unmapped],
  })
  // A Part or a location is not vocabulary.
  for (const model of ['part', 'location']) {
    assert.throws(() =>
      validate('BriefPage', {
        schema_version: 'bench-intake-brief-page/1',
        index: 1,
        entries: [{ ...unmapped, reference: { ...entry.reference, model } }],
      }),
    )
  }
})

test('read_guide names a section or none, and read_vocabulary filters by kind and name', () => {
  validate('SessionReadGuideArgs', {})
  validate('SessionReadGuideArgs', { section: 'logo-look-alikes' })
  assert.throws(() => validate('SessionReadGuideArgs', { section: 'Logo look-alikes' }))
  assert.throws(() => validate('SessionReadGuideArgs', { section: 'logos', stage: 'images' }))
  validate('SessionReadVocabularyArgs', {})
  validate('SessionReadVocabularyArgs', { kind: 'category', search: 'diod' })
  validate('SessionReadVocabularyArgs', { kind: 'company', page_token: 'eyJhIjoxfQ' })
  validate('SessionReadVocabularyArgs', { kind: 'company', pk: '62' })
  assert.throws(() => validate('SessionReadVocabularyArgs', { kind: 'company', pk: '0' }))
  validate('SessionReadVocabularyArgs', { kind: 'category_parameter', category: '12' })
  assert.throws(() => validate('SessionReadVocabularyArgs', { category: 'ICs' }))
  assert.throws(() => validate('SessionReadVocabularyArgs', { kind: 'part' }))
  assert.throws(() => validate('SessionReadVocabularyArgs', { search: '' }))
  assert.throws(() => validate('SessionReadVocabularyArgs', { search: 'x'.repeat(101) }))
  assert.throws(() => validate('SessionReadVocabularyArgs', { page_token: 'a b' }))
})
