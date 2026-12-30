import { assert, test } from 'vitest'
import { conforms, validate } from './index.ts'

const id = (n: number) => `5a1e2f30-41bc-4d7e-a9f0-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const note = { kind: 'note', note_id: id(1), text_sha256: digest('a') }
const photo = { kind: 'media_version', evidence_id: id(2), version_id: id(3), sha256: digest('b') }
const reliesOn = { fields: ['identity'], sources: [note, photo] }
const web = { kind: 'web_page', url: 'https://example.com/1n4148.pdf', title: 'Datasheet' }

const photoReference = { kind: 'media_version', version_id: id(3) }
const examine = {
  schema_version: 'examine-identity/2',
  subject_id: id(10),
  summary: 'Reel of 1N4148 diodes.',
  sources: [photo],
  relies_on: reliesOn,
  markings: [{ observation_id: id(11), text: ['TK-1N4148', '2338'] }],
  candidates: [
    {
      mpn: '1N4148',
      manufacturer: 'Diodes Inc.',
      confidence: 'medium',
      sources: [photoReference],
    },
  ],
  maker: {
    name: 'Diodes Inc.',
    method: 'logo_match',
    logo_id: 'diodes',
    confidence: 'high',
    sources: [photoReference],
  },
  nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [photoReference] },
  match_notes: [
    {
      kind: 'alias',
      text: 'TK-1N4148 is the distributor’s house number.',
      key: { kind: 'house_number', value: 'TK-1N4148' },
    },
  ],
}
const facts = {
  schema_version: 'examine-facts/1',
  subject_id: id(10),
  summary: 'Fifty diodes on a sealed reel.',
  sources: [photo],
  relies_on: { fields: ['quantity'], sources: [photo] },
  quantity: {
    value: '50',
    basis: 'Printed on the reel label.',
    confidence: 'high',
    sources: [photoReference],
  },
  packaging: { value: { kind: 'reel', seal: 'sealed' }, confidence: 'high' },
  date_code: { determined: false, why: 'The date code is scratched off.' },
}
const researchIdentity = {
  schema_version: 'research-identity/1',
  subject_id: id(10),
  summary: 'Identified as 1N4148W-7-F.',
  sources: [photo, web],
  relies_on: reliesOn,
  resolution: 'resolved',
  mpn: '1N4148W-7-F',
  mpn_evidence: { confidence: 'high', sources: [web] },
  manufacturer: 'Diodes Incorporated',
  manufacturer_evidence: { confidence: 'high', sources: [photo] },
  aliases: [{ value: 'TK-1N4148', kind: 'house_number', sources: [photo], confidence: 'medium' }],
}
const research = {
  schema_version: 'research/1',
  subject_id: id(10),
  summary: 'Small-signal switching diode.',
  sources: [note, web],
  relies_on: { fields: ['research'], sources: [note] },
  description: { text: 'Switching diode, 100 V, SOD-123.', sources: [note], confidence: 'high' },
  parameters: [
    {
      name: 'Reverse voltage',
      value: '100 V',
      template: null,
      category_mapping: null,
      sources: [note, web],
      confidence: 'high',
      pages: [2],
    },
  ],
  datasheet: { url: 'https://example.com/1n4148.pdf', pages: [1, 2], sources: [note] },
  conflicts: [{ field: 'package', values: ['SOD-123', 'SOD-323'], sources: [note] }],
}
const images = {
  schema_version: 'images/1',
  subject_id: id(10),
  summary: 'The reel, upright.',
  sources: [photo],
  relies_on: { fields: ['images'], sources: [photo] },
  images: [
    {
      role: 'part_image',
      recipe: {
        version: 'bench-intake-view/2',
        source_version_id: id(3),
        source_digest: digest('b'),
        page: 1,
        page_width: 768,
        page_height: 512,
        view: {
          region: { x: 10, y: 20, width: 300, height: 200 },
          quarter_turns: 1,
          straighten_millidegrees: 3500,
        },
        light: {
          white_balance: true,
          contrast_clip_permille: null,
          gamma_thousandths: null,
          sharpen: false,
        },
      },
    },
  ],
}

test('each stage has its own typed output, and readers accept every kind', () => {
  for (const proposal of [examine, facts, researchIdentity, research, images]) {
    validate('StageProposal', proposal)
  }
  // `propose` publishes Examine's and Research's kinds; images go through their own tool.
  validate('SessionStageProposeArgs', { proposal: examine })
  validate('SessionStageProposeArgs', { proposal: facts })
  validate('SessionStageProposeArgs', { proposal: research })
  assert.throws(() => validate('SessionStageProposeArgs', { proposal: images }))
})

test('a typed output refuses fields of another kind, and web pages stay Research’s', () => {
  assert.throws(() => validate('StageProposal', { ...examine, category: research.parameters }))
  // The identity holds no facts, and the facts no identity field.
  assert.throws(() => validate('StageProposal', { ...examine, quantity: facts.quantity }))
  assert.throws(() => validate('StageProposal', { ...facts, maker: examine.maker }))
  assert.throws(() =>
    validate('StageProposal', { ...examine, nsn: { ...examine.nsn, value: '5961011234567' } }),
  )
  // Examine cites delivered evidence only; Research's values may also name a web page.
  assert.throws(() => validate('StageProposal', { ...examine, sources: [web] }))
  validate('StageProposal', {
    ...research,
    description: { text: 'Diode', sources: [web], confidence: 'medium' },
  })
  assert.throws(() => validate('StageProposal', { ...researchIdentity, resolution: 'maybe' }))
})

test('a suggested tag is one InvenTree can hold, with its sources, and there are eight at most', () => {
  const tag = (name: string) => ({ name, sources: [note], confidence: 'medium' })
  const tagged = (...tags: object[]) => ({ ...research, tags })
  const many = (count: number) => Array.from({ length: count }, (_, n) => tag(`Tag ${n}`))
  const takes = (proposal: object) => conforms('ResearchV1', proposal)

  for (const name of [
    'SMD',
    'New old stock',
    'x',
    'nsn:5961-00-123-4567',
    '10\u00b5F',
    'x'.repeat(100),
  ]) {
    assert.isTrue(takes(tagged(tag(name))), name)
  }
  const refused = [
    '',
    ' ',
    ' SMD',
    'SMD ',
    'SMD, reel',
    ',',
    'SMD\nreel',
    'SMD\u2028reel',
    'S\u200bMD',
  ]
  for (const name of [...refused, 'x'.repeat(101)]) {
    assert.isFalse(takes(tagged(tag(name))), JSON.stringify(name))
  }
  assert.deepEqual(
    [many(0), many(8), many(9)].map((tags) => takes(tagged(...tags))),
    [false, true, false],
  )
  const { sources: _sources, ...unsourced } = tag('SMD')
  assert.isFalse(takes(tagged(unsourced)))
  assert.isTrue(takes(tagged({ ...tag('SMD'), sources: [web], reason: 'Its package.' })))
})

test('a session that may not suggest tags is offered the same outputs without them', () => {
  const tags = [{ name: 'SMD', sources: [note], confidence: 'medium' }]
  for (const proposal of [examine, facts, researchIdentity, research]) {
    validate('SessionUntaggedProposeArgs', { proposal })
  }
  validate('SessionStageProposeArgs', { proposal: { ...research, tags } })
  assert.isFalse(conforms('SessionUntaggedProposeArgs', { proposal: { ...research, tags } }))
  assert.isFalse(conforms('SessionUntaggedProposeArgs', { proposal: images }))
})

test('every agent value carries a level, and Research’s identity values their evidence', () => {
  const { confidence: _level, ...unlevelled } = research.description
  assert.throws(() => validate('StageProposal', { ...research, description: unlevelled }))
  assert.throws(() =>
    validate('StageProposal', {
      ...examine,
      candidates: [{ mpn: '1N4148', sources: [photoReference] }],
    }),
  )
  // An MPN needs its evidence, and evidence needs its value.
  const { mpn_evidence: _mpn, ...bare } = researchIdentity
  assert.throws(() => validate('StageProposal', bare))
  const { mpn: _value, ...orphaned } = researchIdentity
  assert.throws(() => validate('StageProposal', orphaned))
  const { mpn: _m, mpn_evidence: _e, ...neither } = researchIdentity
  validate('StageProposal', neither)
  const { confidence: _alias, ...alias } = researchIdentity.aliases[0]
  assert.throws(() => validate('StageProposal', { ...researchIdentity, aliases: [alias] }))
  // An alias or a cross-reference found on a web page cites it, as an MPN may.
  validate('StageProposal', {
    ...researchIdentity,
    aliases: [{ ...researchIdentity.aliases[0], sources: [web] }],
    cross_references: [
      { mpn: '1N4148WS', relation: 'similar', sources: [web], confidence: 'medium' },
    ],
  })
  // So do a datasheet found through a page and a conflict between pages.
  validate('StageProposal', {
    ...research,
    datasheet: { ...research.datasheet, sources: [web] },
    conflicts: [{ ...research.conflicts[0], sources: [note, web] }],
  })
})

test('an image recipe carries no marks', () => {
  const marked = structuredClone(images)
  Object.assign(marked.images[0].recipe, {
    marks: [{ kind: 'box', geometry: { x: 0, y: 0, width: 10, height: 10 } }],
  })
  assert.throws(() => validate('StageProposal', marked))
})

test('a lot input seals its Match outcome and mode; an outcome carries its revision and modes', () => {
  validate('SealedMatch', { outcome: null, mode: { stage: 'research', mode: 'identify' } })
  validate('SealedMatch', {
    outcome: { revision: '9007199254740993', basis: { kind: 'decision', decision: 'fill_gaps' } },
    mode: { stage: 'research', mode: 'gaps', fields: ['datasheet'] },
  })
  validate('SealedMatch', {
    outcome: { revision: '3', basis: { kind: 'clear' } },
    mode: { stage: 'images', mode: 'stock', part_image: true },
  })
  assert.throws(() =>
    validate('SealedMatch', {
      outcome: null,
      mode: { stage: 'research', mode: 'gaps', fields: ['part_image'] },
    }),
  )
  validate('MatchOutcome', {
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: id(10),
    revision: '4',
    basis: { kind: 'decision', decision: 'add_stock' },
    research: { stage: 'research', mode: 'skipped' },
    images: { stage: 'images', mode: 'stock', part_image: false },
  })
  // Identifying the lot is an outcome of its own: Research identifies and Images waits.
  validate('MatchOutcome', {
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: id(10),
    revision: '2',
    basis: { kind: 'identify' },
    research: { stage: 'research', mode: 'identify' },
    images: { stage: 'images', mode: 'waiting' },
  })
  assert.throws(() =>
    validate('MatchOutcome', {
      schema_version: 'bench-intake-match-outcome/1',
      lot_id: id(10),
      revision: '2',
      basis: { kind: 'identify' },
      research: { stage: 'research', mode: 'full' },
      images: { stage: 'images', mode: 'waiting' },
    }),
  )
  // A clear verdict or decision never sets identify mode.
  assert.throws(() =>
    validate('MatchOutcome', {
      schema_version: 'bench-intake-match-outcome/1',
      lot_id: id(10),
      revision: '4',
      basis: { kind: 'clear' },
      research: { stage: 'research', mode: 'identify' },
      images: { stage: 'images', mode: 'full' },
    }),
  )
})

test('a revision names each change, who made it and the brief revision', () => {
  const base = { id: id(20), seq: '7', created_at: '2026-11-25T01:02:03.000Z', kind: 'revision' }
  const unnamed = { fields: ['identity'], reason: 'The lot’s identity was revised.' }
  assert.throws(() => validate('SessionInboxItem', { ...base, payload: unnamed }))
  validate('SessionInboxItem', {
    ...base,
    payload: {
      schema_version: 'bench-intake-revision/2',
      fields: ['markings', 'identity'],
      reason: 'The operator corrected a reading.',
      changes: [
        {
          kind: 'reading',
          observation_id: id(11),
          reading_from: { markings: ['16.000 ECS'] },
          reading_to: { markings: ['16.000 ECS 2338'] },
        },
        {
          kind: 'proposal',
          proposal_id: id(21),
          proposal_kind: 'research/1',
          state: 'stale',
          reason: 'operator_correction',
        },
        { kind: 'field', subject_id: id(10), field: 'quantity', from: null, to: '50 counted' },
        { kind: 'observation', observation_id: id(11), lot_from: id(10), lot_to: null },
        { kind: 'evidence', evidence_id: id(2), removed: true },
        { kind: 'match', lot_id: id(10), from: '2', to: '3' },
      ],
      source: { kind: 'operator', actor_id: id(22) },
      brief_revision: '9007199254740993',
    },
  })
  assert.throws(() =>
    validate('SessionInboxItem', {
      ...base,
      payload: {
        schema_version: 'bench-intake-revision/2',
        fields: ['identity'],
        reason: 'Nothing changed.',
        changes: [],
        source: { kind: 'match' },
        brief_revision: '3',
      },
    }),
  )
})

test('an ask may name new evidence or a conflict, which the stored question leaves out', () => {
  const ask = {
    schema_version: 'bench-intake-question/2',
    subject_id: id(10),
    reason: 'The datasheet disagrees with the reading.',
    fields: ['identity'],
    steps: [
      {
        id: 'mpn',
        prompt: 'Which part number is right?',
        assumption: 'Using the reading.',
        answer: { kind: 'text' },
      },
    ],
  }
  const extended = {
    ...ask,
    new_evidence: [{ evidence_id: id(2), version_id: id(3) }],
    conflict: 'reading 74HC00 against datasheet 74HCT00',
  }
  validate('SessionStageAskArgs', extended)
  assert.throws(() => validate('SessionAskArgsV2', extended))
  assert.throws(() => validate('SessionStageAskArgs', { ...ask, conflict: '' }))
  // Only a stage session's question can block approval.
  for (const blocks of [true, false]) {
    validate('SessionStageAskArgs', { ...ask, blocks_approval: blocks })
    assert.throws(() => validate('SessionAskArgsV2', { ...ask, blocks_approval: blocks }))
  }
  assert.throws(() => validate('SessionStageAskArgs', { ...ask, blocks_approval: 'yes' }))
})

test('a photo release names the view it releases; ask and fetch results carry their extras', () => {
  validate('SessionOutboxItem', {
    session_id: id(30),
    seq: '4',
    created_at: '2026-11-25T01:02:03.000Z',
    kind: 'photo_release',
    payload: { view_seq: '3' },
  })
  validate('SessionToolResult', { ok: true, pending_inbox: 0, view_seq: '3' })
  validate('SessionToolResult', {
    ok: true,
    pending_inbox: 0,
    id: id(31),
    existing_question: {
      question: {
        kind: 'question',
        question_id: id(31),
        job_id: id(32),
        subject_id: id(10),
        fields: ['quantity'],
        state: 'answered',
        title: 'How many?',
        steps: [{ id: 'count', prompt: 'How many?', assumption: 'One.' }],
        answer_id: id(33),
      },
      answer: {
        kind: 'answer',
        source: 'human',
        question_id: id(31),
        answer_id: id(33),
        subject_id: id(10),
        actor_id: id(22),
        answered_at: '2026-11-25T01:02:03.000Z',
        steps: [{ step_id: 'count', prompt: 'How many?', value: '50 counted' }],
      },
    },
  })
})
