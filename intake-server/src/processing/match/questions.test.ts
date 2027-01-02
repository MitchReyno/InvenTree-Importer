import { validate, type MatchCandidateDto, type MatchKeyDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { lotCandidate, partCandidate } from '#test/support/match-results.ts'
import type { LeftOutChange } from './outcome.ts'
import { fillable, matchQuestion, questionOptions } from './questions.ts'

type Kind = Parameters<typeof matchQuestion>[0]

/** A question checked against the contract its step is stored and shown by. */
function question(
  kind: Kind,
  candidates: MatchCandidateDto[] = [],
  contribution?: Parameters<typeof matchQuestion>[2]['contribution'],
  label = 'Packet A',
) {
  const content = matchQuestion(kind, label, { keys: [], candidates, notes: [], contribution })
  validate('QuestionStep', content.steps[0])
  return content
}

const OWN = { pk: '200', name: 'Red LED', has_image: false, state: 'active' as const }

describe('questions', () => {
  test('offers the lot’s Part in Capture first, when nothing found offers it', () => {
    const fillable = (pk: string) =>
      partCandidate({
        part: { pk, name: `Part ${pk}`, has_image: true },
        missing: [{ kind: 'datasheet' }],
      })
    const ids = (kind: Kind, candidates: MatchCandidateDto[], capture_part = OWN) =>
      questionOptions(kind, { candidates, capture_part }).map(({ id }) => id)
    const others = ['new_part', 'already_imported']

    assert.deepEqual(ids('target_lost', []), ['add_stock_own', ...others])
    assert.deepEqual(ids('unresolved', []), others)
    assert.deepEqual(ids('candidates', [fillable('1')]), [
      ...['add_stock_own', 'add_stock_1', 'fill_gaps_1'],
      ...others,
    ])
    // A step takes six options: filling the second Part goes, never adding stock to one.
    assert.deepEqual(ids('candidates', [fillable('1'), fillable('2')]), [
      ...['add_stock_own', 'add_stock_1', 'fill_gaps_1', 'add_stock_2'],
      ...others,
    ])
    const found = [fillable('1'), fillable('2'), fillable(OWN.pk)]
    assert.include(ids('candidates', found), 'add_stock_own', 'one found past the second')
    assert.notInclude(ids('candidates', [fillable(OWN.pk)]), 'add_stock_own')
  })

  test('says of the lot’s Part in Capture what changed, and offers it unless it is gone', () => {
    const keys: MatchKeyDto[] = [{ kind: 'mpn', mpn: 'ZZ-999', manufacturer: 'Yageo' }]
    const asked = (state: 'active' | 'inactive' | 'gone', searched = keys) => {
      const capture_part = { ...OWN, ipn: 'RES-1', state }
      const found = { keys: searched, candidates: [], notes: [], capture_part }
      const content = matchQuestion('target_lost', 'Packet A', found)
      validate('QuestionStep', content.steps[0])
      const { answer } = content.steps[0]!
      return {
        ...content,
        labels: answer.kind === 'choice' ? answer.options.map(({ label }) => label) : [],
        detail: answer.kind === 'choice' ? answer.options[0]!.detail : undefined,
      }
    }

    assert.include(asked('active').reason, 'RES-1 · Red LED in Capture, but what Match now knows')
    assert.include(asked('active', []).reason, 'no identifiers to search')
    assert.include(asked('active').labels, 'Add stock to RES-1')
    assert.include(asked('gone').reason, 'no longer in InvenTree')
    assert.deepEqual(asked('gone').labels, ["It's a new Part", 'Already imported'])
    assert.notInclude(asked('active').reason + asked('active').detail, 'nactive')
    for (const searched of [keys, []]) {
      const { title, reason, labels, detail } = asked('inactive', searched)
      assert.strictEqual(title, 'Add this lot to RES-1?')
      assert.include(reason, 'InvenTree marks that Part as inactive')
      assert.include(labels, 'Add stock to RES-1')
      assert.match(detail!, /^Inactive in InvenTree · /)
    }
  })

  test('says that a found Part is inactive wherever it is offered, and keeps it out of a batch answer', () => {
    const lacks = { missing: [{ kind: 'datasheet' as const }] }
    const other = partCandidate({ part: { pk: '145', name: 'Other', has_image: true } })
    const candidates = [partCandidate(lacks), other]
    const found = { keys: [], notes: [], candidates, inactive: ['144'] }
    const details = Object.fromEntries(
      questionOptions('candidates', found).map(({ id, detail }) => [id, detail]),
    )
    assert.match(details.add_stock_inactive_1!, /^Inactive in InvenTree · No research/)
    assert.match(details.fill_gaps_1!, /^Inactive in InvenTree · Research only/)
    assert.notInclude(details.add_stock_2, 'Inactive')

    const asked = matchQuestion('candidates', 'Packet A', found)
    validate('QuestionStep', asked.steps[0])
    assert.deepEqual(asked.inactive, ['144'])
    const [first, about, second] = asked.reason.split('\n')
    assert.notInclude(first, 'inactive', 'the lot isn’t on it')
    assert.include(about, 'InvenTree marks it as inactive.')
    assert.notInclude(second, 'inactive')

    // Once the lot is on it, the one line the page shows says so too.
    const capture_part = { ...partCandidate().part, state: 'inactive' as const }
    const { reason } = matchQuestion('candidates', 'Packet A', { ...found, capture_part })
    assert.include(reason.split('\n')[0], 'InvenTree marks that Part as inactive')
  })

  test('a question about a lot the operator left out says first what changed', () => {
    const asked = (kind: Kind, leftOut: LeftOutChange, keys: MatchKeyDto[] = []) => {
      const candidates = kind === 'candidates' ? [partCandidate()] : []
      const found = { keys, candidates, notes: [] }
      const { title, reason, steps } = matchQuestion(kind, 'Packet A', found, leftOut)
      const { answer } = steps[0]!
      const ids = answer.kind === 'choice' ? answer.options.map(({ id }) => id) : []
      assert.include(ids, 'already_imported', 'it can be left out again')
      return { title, first: reason.split('\n')[0]! }
    }
    for (const kind of ['unresolved', 'target_lost', 'candidates'] as const) {
      const { first } = asked(kind, 'round_over')
      assert.include(first, 'the import round that had it is over and never added it')
      assert.include(first, 'wait for your answer')
    }
    assert.strictEqual(asked('unresolved', 'round_over').title, 'Packet A was never added')
    assert.include(asked('unresolved', 'photos_left').first, 'have since moved away')
    const { first } = asked('unresolved', 'identity_changed', [
      { kind: 'mpn', mpn: 'ZZ-999', manufacturer: 'Yageo' },
    ])
    assert.include(first, 'what identifies it has changed since. Match found nothing in InvenTree')
  })

  test('found Parts are asked about with the lot’s own beside them, told apart by name', () => {
    const same = partCandidate({ part: { pk: '144', name: OWN.name, has_image: true } })
    const found = { keys: [], candidates: [same], notes: [], capture_part: OWN }
    const { reason } = matchQuestion('candidates', 'Packet A', found)

    // The page shows the first line alone.
    const [first] = reason.split('\n')
    assert.include(first, 'This lot is on Red LED in Capture')
    const third = partCandidate({ part: { pk: OWN.pk, name: OWN.name, has_image: false } })
    const many = { ...found, candidates: [same, same, third] }
    assert.include(
      matchQuestion('candidates', 'Packet A', many).reason,
      'one of the Parts Match found',
    )
    assert.deepEqual(
      questionOptions('candidates', found)
        .slice(0, 2)
        .map(({ label }) => label),
      ['Add stock to Red LED (Part 200)', 'Add stock to Red LED (Part 144)'],
    )
  })

  test('a missing supplier Part alone offers no fill, and another batch’s lot offers no add stock', () => {
    const supplierOnly = partCandidate({ missing: [{ kind: 'supplier_part' }] })
    assert.deepEqual(
      questionOptions('candidates', { candidates: [supplierOnly] }).map((option) => option.id),
      ['add_stock_1', 'new_part', 'already_imported'],
    )
    assert.deepEqual(
      questionOptions('candidates', { candidates: [lotCandidate] }).map((option) => option.id),
      ['new_part', 'already_imported'],
    )
    assert.deepEqual(
      questionOptions('contribution', { candidates: [] }).map((option) => option.id),
      ['already_imported', 'keep_held'],
    )
  })

  test('a Part InvenTree doesn’t mark purchaseable says its company parts weren’t checked', () => {
    const reason = (missing: Parameters<typeof partCandidate>[0]) =>
      question('candidates', [partCandidate(missing)]).reason.split('\n')[1]
    const unchecked =
      "InvenTree doesn't mark it purchaseable, so its manufacturer and supplier Parts weren't checked."
    const lacking = { missing: [{ kind: 'datasheet' as const }] }

    assert.include(
      reason({ ...lacking, company_parts_apply: false }),
      `InvenTree is missing a datasheet. ${unchecked}`,
    )
    assert.include(reason({ missing: [], company_parts_apply: false }), unchecked)
    assert.notInclude(reason(lacking), 'purchaseable')
  })

  test('each option says which Part its decision is for', () => {
    const second = partCandidate({
      part: { pk: '145', name: 'Chip resistor', has_image: false },
      missing: [{ kind: 'part_image' }],
    })
    const third = partCandidate({ part: { pk: '146', name: 'Another', has_image: true } })

    assert.deepEqual(
      questionOptions('candidates', {
        candidates: [lotCandidate, partCandidate(), second, third],
      }).map(({ id, label, effect }) => [id, label, 'partPk' in effect ? effect.partPk : null]),
      [
        ['add_stock_1', 'Add stock to RES-0144', '144'],
        ['add_stock_2', 'Add stock to Chip resistor', '145'],
        ['fill_gaps_2', "Add stock to Chip resistor, and fill what's missing", '145'],
        ['new_part', "It's a new Part", null],
        ['already_imported', 'Already imported', null],
      ],
    )
  })

  test('long names are cut so that every option still reads differently', () => {
    const long = (pk: string, last: string) =>
      partCandidate({
        part: { pk, name: `${'Resistor '.repeat(10)}${last}`, has_image: true },
        missing: [{ kind: 'datasheet' }],
      })
    const { answer } = question('candidates', [long('144', '1%'), long('145', '5%')]).steps[0]!
    const labels = answer.kind === 'choice' ? answer.options.map(({ label }) => label) : []

    assert.strictEqual(new Set(labels).size, labels.length)
    assert.match(labels[0]!, /^Add stock to Resistor .*… \(Part 144\)$/)
    assert.match(labels[3]!, /^Add stock to Resistor .*… \(Part 145\), and fill what's missing$/)
    // The longest name and number a Part may have still fit the contract, which `question` checks.
    question('candidates', [long('9223372036854775807', '1%')])
    const whole = partCandidate({ part: { pk: '1', name: 'R'.repeat(67), has_image: true } })
    assert.strictEqual(
      questionOptions('candidates', { candidates: [whole] })[0]!.label,
      `Add stock to ${'R'.repeat(67)}`,
    )
  })

  test('Parts that share a name, or whose name ends like a number, are told apart', () => {
    const labels = (...names: [pk: string, name: string, ipn?: string][]) =>
      questionOptions('candidates', {
        candidates: names.map(([pk, name, ipn]) =>
          partCandidate({ part: { pk, name, ...(ipn ? { ipn } : {}), has_image: true } }),
        ),
      })
        .map(({ label }) => label)
        .slice(0, names.length)

    assert.deepEqual(labels(['1', 'Diode'], ['2', 'Diode']), [
      'Add stock to Diode (Part 1)',
      'Add stock to Diode (Part 2)',
    ])
    assert.deepEqual(labels(['1', 'Diode'], ['2', 'Relay']), [
      'Add stock to Diode',
      'Add stock to Relay',
    ])
    // The label shows the IPN, so revisions of one Part share it whatever their names are.
    assert.deepEqual(labels(['1', 'Old', 'D-1'], ['2', 'New', 'D-1']), [
      'Add stock to D-1 (Part 1)',
      'Add stock to D-1 (Part 2)',
    ])
    const [cut, alike] = labels(['144', 'R'.repeat(68)], ['145', `${'R'.repeat(55)}… (Part 144)`])
    assert.strictEqual(cut, `Add stock to ${'R'.repeat(55)}… (Part 144)`)
    assert.notStrictEqual(cut, alike)
    // Every option of two fillable Parts, whose names imitate each other's labels.
    const names = ['Diode', 'Diode (Part 9)', 'R'.repeat(80), `${'R'.repeat(55)}… (Part 1)`]
    const imitating = names.flatMap((name) => [
      name,
      `${name}, and fill what's missing`,
      `${name} (Part 1), and fill what's missing`,
    ])
    for (const first of imitating) {
      for (const second of imitating) {
        const offered = [first, second].map((name, index) =>
          partCandidate({
            part: { pk: String(index + 1), name, has_image: true },
            missing: [{ kind: 'datasheet' }],
          }),
        )
        const all = questionOptions('candidates', { candidates: offered }).map(({ label }) => label)
        assert.strictEqual(new Set(all).size, 6, `${first} | ${second}`)
      }
    }
  })

  test('keeping a lot held decides nothing, and only that question refuses other words', () => {
    const [, held] = questionOptions('contribution', { candidates: [] })
    const other = (kind: Kind) => {
      const { answer } = question(kind).steps[0]!
      return answer.kind === 'choice' && answer.other
    }

    assert.deepEqual(held!.effect, { kind: 'held' })
    assert.isFalse(other('contribution'))
    for (const kind of ['candidates', 'unresolved', 'target_lost', 'conflict'] as const) {
      assert.isTrue(other(kind), kind)
    }
  })

  test('a lost Part with nothing to search with says so', () => {
    const lost = (keys: MatchKeyDto[]) =>
      matchQuestion('target_lost', 'Packet A', { keys, candidates: [], notes: [] }).reason

    assert.include(lost([]), 'no identifiers to search')
    assert.include(
      lost([{ kind: 'mpn', mpn: 'RC0603', manufacturer: 'Yageo' }]),
      'found no candidates',
    )
  })

  test('the title says how sure Match is, and of how many', () => {
    const another = partCandidate({ part: { pk: '145', name: 'Another', has_image: true } })
    const title = (...args: Parameters<typeof question>) => question(...args).title

    assert.strictEqual(
      title('candidates', [partCandidate()]),
      'This looks like existing Part RES-0144',
    )
    assert.strictEqual(
      title('candidates', [partCandidate({ verdict: 'possible' })]),
      'This may be existing Part RES-0144',
    )
    assert.strictEqual(
      title('candidates', [partCandidate(), another, lotCandidate]),
      'This may be one of 2 existing Parts',
    )
    assert.strictEqual(title('candidates', [lotCandidate]), 'Another batch has a lot like this one')
    assert.strictEqual(title('unresolved'), 'What is Packet A?')
    assert.strictEqual(title('conflict'), 'Research says Packet A is a different part')
    assert.isAtMost(title('conflict', [], undefined, 'L'.repeat(256)).length, 120)
  })

  test('the reason lists what was found and what InvenTree lacks', () => {
    const another = partCandidate({ part: { pk: '145', name: 'Another', has_image: true } })
    const lacking = partCandidate({
      missing: [
        { kind: 'datasheet' },
        { kind: 'supplier_part' },
        { kind: 'parameter', template: '1' },
        { kind: 'parameter', template: '2' },
      ],
    })

    assert.deepEqual(
      question('candidates', [lacking, another, lotCandidate]).reason.split('\n').slice(1),
      [
        'RES-0144 · 10k resistor 0603 — InvenTree is missing a datasheet, a supplier Part for this supplier, 2 key parameters.',
        'Another',
        'Reel in Other batch, not yet approved',
      ],
    )
  })

  test('an earlier approval the operator may not open says so', () => {
    const readable = {
      readable: true,
      run_id: testId('f', 1),
      batch_id: testId('c', 1),
      stock: 'created',
    } as const

    assert.include(
      question('contribution', [], { readable: false }).reason,
      'in a round you cannot open',
    )
    assert.include(question('contribution', [], readable).reason, 'An earlier import round')
  })

  test('only what Research or Images can add counts as fillable', () => {
    const lacks = (kind: 'datasheet' | 'part_image' | 'manufacturer_part' | 'supplier_part') =>
      fillable(partCandidate({ missing: [{ kind }] }))

    assert.isTrue(lacks('datasheet') && lacks('part_image'))
    assert.isTrue(fillable(partCandidate({ missing: [{ kind: 'parameter', template: '1' }] })))
    assert.isFalse(lacks('manufacturer_part') || lacks('supplier_part'))
  })
})
