import { assert, describe, test } from 'vitest'
import { ExamineFactsV1, ExamineIdentityV2 } from './processing.ts'
import { checkedPart } from './testing/index.ts'

const id = (n: number) => `5a1e2f30-41bc-4d7e-a9f0-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const note = { kind: 'note', note_id: id(1), text_sha256: digest('a') }
const photo = { kind: 'media_version', evidence_id: id(2), version_id: id(3), sha256: digest('b') }
const reading = { kind: 'evidence_observation', evidence_observation_id: id(4), revision: '2' }
const answer = { kind: 'inbox_item', inbox_item_id: id(5) }

const photoRef = { kind: 'media_version', version_id: id(3) }
const readingRef = { kind: 'evidence_observation', evidence_observation_id: id(4) }
const noteRef = { kind: 'note', note_id: id(1) }
const answerRef = { kind: 'inbox_item', inbox_item_id: id(5) }

const identity = {
  schema_version: 'examine-identity/2',
  subject_id: id(10),
  summary: 'Reel of 1N4148 diodes.',
  sources: [photo],
  relies_on: { fields: ['identity'], sources: [photo, reading] },
  markings: [{ observation_id: id(4), text: ['TK-1N4148', '2338'] }],
  candidates: [
    {
      mpn: '1N4148',
      manufacturer: 'Diodes Inc.',
      confidence: 'medium',
      sources: [readingRef],
    },
  ],
  maker: { name: 'Diodes Inc.', method: 'logo_match', confidence: 'high', sources: [readingRef] },
  nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [photoRef] },
}

const facts = {
  schema_version: 'examine-facts/1',
  subject_id: id(10),
  summary: 'One sealed reel of 50.',
  sources: [photo],
  relies_on: { fields: ['quantity'], sources: [photo, reading, note, answer] },
  quantity: {
    value: '50',
    basis: 'Printed on the reel label.',
    confidence: 'high',
    sources: [readingRef, answerRef],
  },
  packaging: {
    value: { kind: 'reel', seal: 'sealed' },
    confidence: 'high',
    sources: [photoRef],
  },
  date_code: { determined: false, why: 'The code is scratched off.' },
  condition: { value: 'new, unused', confidence: 'medium' },
  nos_signals: {
    value: ['factory seal', 'original label'],
    confidence: 'low',
    sources: [noteRef],
    alternatives: [{ value: ['resealed bag'], confidence: 'low', sources: [photoRef] }],
    why: 'The seal looks factory-made but the bag is creased.',
  },
}

function accepts(schema: typeof ExamineFactsV1 | typeof ExamineIdentityV2, value: unknown) {
  checkedPart('Examine output', schema, value)
}

/** Asserts a refusal naming each given path. */
function refuses(
  schema: typeof ExamineFactsV1 | typeof ExamineIdentityV2,
  value: unknown,
  ...paths: string[]
) {
  let message = ''
  try {
    checkedPart('Examine output', schema, value)
  } catch (error) {
    message = (error as Error).message
  }
  assert.match(message, /refuses the built value/u, 'the value was accepted')
  for (const path of paths) {
    assert.include(message, path)
  }
}

describe('examine-facts/1', () => {
  test('accepts a record whose values name sources, could not determine one, and name none', () => {
    accepts(ExamineFactsV1, facts)
  })

  test('quantity with no source', () => {
    const { sources: _sources, ...unsourced } = facts.quantity
    refuses(ExamineFactsV1, { ...facts, quantity: unsourced }, '/quantity')
    refuses(ExamineFactsV1, { ...facts, quantity: { ...facts.quantity, sources: [] } }, '/quantity')
    accepts(ExamineFactsV1, {
      ...facts,
      quantity: { ...facts.quantity, sources: [photoRef] },
      condition: { value: 'new, unused', confidence: 'medium' },
    })
  })

  test('a quantity with a value states its basis', () => {
    const { basis: _basis, ...unbased } = facts.quantity
    refuses(ExamineFactsV1, { ...facts, quantity: unbased }, '/quantity')
  })

  test('illegible date code', () => {
    accepts(ExamineFactsV1, { ...facts, date_code: { determined: false, why: 'Scratched off.' } })
    refuses(ExamineFactsV1, { ...facts, date_code: { determined: false } }, '/date_code')
    refuses(
      ExamineFactsV1,
      { ...facts, date_code: { determined: false, why: 'Scratched off.', value: '2338' } },
      '/date_code',
    )
    refuses(
      ExamineFactsV1,
      { ...facts, date_code: { determined: false, why: 'Scratched off.', confidence: 'low' } },
      '/date_code',
    )
    accepts(ExamineFactsV1, { ...facts, date_code: { value: '2338', confidence: 'medium' } })
  })

  test('an identity field among the facts', () => {
    const maker = { value: 'Texas Instruments', confidence: 'high', sources: [photoRef] }
    // The schema refuses the field; the server's stage-field check names it.
    refuses(ExamineFactsV1, { ...facts, maker })
    refuses(ExamineFactsV1, { ...facts, markings: identity.markings })
    const {
      quantity: _quantity,
      packaging: _packaging,
      condition: _condition,
      nos_signals: _nosSignals,
      ...rest
    } = facts
    const onlyDateCode = {
      ...rest,
      date_code: { value: '2338', confidence: 'medium', sources: [readingRef] },
    }
    accepts(ExamineFactsV1, onlyDateCode)
  })

  test('a record with no field is refused', () => {
    const empty = {
      schema_version: facts.schema_version,
      subject_id: facts.subject_id,
      summary: facts.summary,
      sources: facts.sources,
      relies_on: facts.relies_on,
    }
    refuses(ExamineFactsV1, empty, '/')
    accepts(ExamineFactsV1, { ...empty, condition: facts.condition })
  })

  test('every value carries one of the three levels', () => {
    const { confidence: _confidence, ...unlevelled } = facts.condition
    refuses(ExamineFactsV1, { ...facts, condition: unlevelled }, '/condition')
    refuses(ExamineFactsV1, { ...facts, condition: { ...facts.condition, confidence: 'likely' } })
    refuses(
      ExamineFactsV1,
      { ...facts, condition: { ...facts.condition, agreement: 'read' } },
      '/condition',
    )
    for (const confidence of ['high', 'medium', 'low']) {
      accepts(ExamineFactsV1, { ...facts, condition: { ...facts.condition, confidence } })
    }
  })

  test('a value names sources only by reference to a relied-on kind', () => {
    const named = (sources: unknown[]) => ({
      ...facts,
      condition: { ...facts.condition, sources },
    })
    accepts(ExamineFactsV1, named([readingRef, photoRef, noteRef, answerRef]))
    // A whole source object is not a reference.
    refuses(ExamineFactsV1, named([photo]), '/condition')
    refuses(ExamineFactsV1, named([{ kind: 'observation_set', lot_id: id(10) }]), '/condition')
    refuses(ExamineFactsV1, named([{ kind: 'web_page', url: 'https://example.com/' }]))
    refuses(ExamineFactsV1, named([readingRef, readingRef]), '/condition')
  })

  test('an alternative carries its own level and sources', () => {
    const alternative = (value: unknown) => ({
      ...facts,
      nos_signals: { ...facts.nos_signals, alternatives: [value] },
    })
    const resealed = { value: ['resealed bag'], confidence: 'medium', sources: [readingRef] }
    accepts(ExamineFactsV1, alternative(resealed))
    const { sources: _sources, ...unsourced } = resealed
    refuses(ExamineFactsV1, alternative(unsourced), '/nos_signals')
    const { confidence: _confidence, ...unlevelled } = resealed
    refuses(ExamineFactsV1, alternative(unlevelled), '/nos_signals')
    refuses(ExamineFactsV1, alternative({ ...resealed, confidence: 'unsure' }), '/nos_signals')
  })
})

describe('examine-identity/2', () => {
  test('accepts an identity whose values each carry a level and sources', () => {
    accepts(ExamineIdentityV2, identity)
    const { maker: _maker, nsn: _nsn, ...bare } = identity
    accepts(ExamineIdentityV2, { ...bare, candidates: [] })
  })

  test('each identity value names at least one source', () => {
    const [candidate] = identity.candidates
    const { sources: _candidateSources, ...unsourcedCandidate } = candidate
    refuses(ExamineIdentityV2, { ...identity, candidates: [unsourcedCandidate] }, '/candidates/0')
    refuses(
      ExamineIdentityV2,
      { ...identity, maker: { ...identity.maker, sources: [] } },
      '/maker/sources',
    )
    refuses(ExamineIdentityV2, { ...identity, nsn: { ...identity.nsn, sources: [] } }, '/nsn')
  })

  test('each identity value carries a level', () => {
    const { confidence: _makerConfidence, ...unlevelledMaker } = identity.maker
    refuses(ExamineIdentityV2, { ...identity, maker: unlevelledMaker }, '/maker')
    const { confidence: _nsnConfidence, ...unlevelledNsn } = identity.nsn
    refuses(ExamineIdentityV2, { ...identity, nsn: unlevelledNsn }, '/nsn')
  })

  test('the facts are not part of the identity', () => {
    refuses(ExamineIdentityV2, { ...identity, quantity: facts.quantity })
    refuses(ExamineIdentityV2, { ...identity, date_code: '2338' })
    refuses(ExamineIdentityV2, { ...identity, packaging: facts.packaging })
    refuses(ExamineIdentityV2, { ...identity, schema_version: 'examine-identity/1' })
  })

  test('an NSN keeps its format', () => {
    refuses(ExamineIdentityV2, { ...identity, nsn: { ...identity.nsn, value: '5961011234567' } })
  })
})

describe('question material', () => {
  const figure = {
    source: { kind: 'evidence_page', evidence_id: id(2), version_id: id(3), page: 1 },
    view: {
      region: { x: 0, y: 0, width: 100, height: 100 },
      quarter_turns: 0,
      straighten_millidegrees: 0,
    },
    caption: 'The bag’s label',
    why: 'The count is printed here, but the bag is opened.',
  }
  const material = {
    prompt: 'How many resistors are in the bag?',
    figures: [figure],
    free_text: true,
  }

  test('rides on a fact with a value and on one that could not be determined', () => {
    accepts(ExamineFactsV1, {
      ...facts,
      quantity: { ...facts.quantity, confidence: 'low', question: material },
      date_code: {
        ...facts.date_code,
        question: { prompt: 'What is the date code?', free_text: true },
      },
      condition: { ...facts.condition, question: material },
    })
  })

  test('has a prompt of at most 500 characters and says whether a typed answer makes sense', () => {
    const quantity = (question: object) => ({ ...facts, quantity: { ...facts.quantity, question } })
    refuses(ExamineFactsV1, quantity({ ...material, prompt: 'x'.repeat(501) }), '/quantity')
    accepts(ExamineFactsV1, quantity({ ...material, prompt: 'x'.repeat(500) }))
    const { free_text: _freeText, ...unsaid } = material
    refuses(ExamineFactsV1, quantity(unsaid), '/quantity')
    refuses(ExamineFactsV1, quantity({ ...material, figures: Array(6).fill(figure) }), '/quantity')
    refuses(ExamineFactsV1, quantity({ ...material, options: ['50', '100'] }), '/quantity')
  })

  test('an identity names the MPN or manufacturer it could not determine, and asks about it', () => {
    const { maker: _maker, ...makerless } = identity
    accepts(ExamineIdentityV2, {
      ...makerless,
      candidates: [],
      undetermined: { mpn: { why: 'The marking is worn.' }, manufacturer: { why: 'No logo.' } },
      questions: { mpn: material, manufacturer: material },
    })
    refuses(ExamineIdentityV2, { ...identity, undetermined: {} }, '/undetermined')
    refuses(
      ExamineIdentityV2,
      { ...identity, undetermined: { type: { why: 'x' } } },
      '/undetermined',
    )
    refuses(ExamineIdentityV2, { ...identity, undetermined: { mpn: {} } }, '/undetermined/mpn')
    refuses(ExamineIdentityV2, { ...identity, questions: {} }, '/questions')
    refuses(ExamineIdentityV2, { ...identity, questions: { nsn: material } }, '/questions')
  })
})
