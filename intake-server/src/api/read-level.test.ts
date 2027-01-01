import { assert, describe, test } from 'vitest'
import { READ_LEVEL, READ_LEVEL_HEADER } from '@invimport/contracts'
import { forReadLevel } from './read-level.ts'

const at = (level: string | string[]) => ({ [READ_LEVEL_HEADER]: level })

function read() {
  return {
    id: 'batch',
    details: { authorship: {}, cited_observations: [], revision_source: {}, change_kinds: [] },
    continuation: { state: 'open' },
    read_underway: false,
    refused_tool: { event: 'item' },
    blocks_approval: true,
    extract_failure: 'pdf_encrypted',
    fetched_from: { url: 'https://maker.example/a.pdf' },
    datasheet_fetch: { lot_id: 'lot', url: 'https://maker.example/a.pdf' },
    last_round: { round_number: '1' },
    record_files: { state: 'ended' },
    latest_round: { state: 'queued', round_need: 'queue' },
    changes: { failed: 0, to_queue: 1 },
    record_file_counts: [{ model: 'part', count: '1' }],
    batch_archived: true,
    waiting_truncated: true,
    undelivered: 'unconfirmed',
    moved_from: 'attempt',
    moved_to: null,
    lot_briefs: [],
    sessions: [
      { id: 'one', continuation: null, parked: true, resume_unavailable: true },
      { id: 'two', archived_batch: true, match_work: { queued: 1 } },
    ],
    removed: [{ id: 'file', removed_versions: [] }],
    origin: { confidence: 'high', stated_reason: 'Printed on the lid.' },
  }
}

describe('read-level', () => {
  test('the latest level gets the read itself', () => {
    const value = read()
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.strictEqual(forReadLevel(at('9999'), value), value)
  })

  test('each older level loses exactly the fields added after it, at any depth', () => {
    const before = { ...read(), latest_round: { state: 'queued' }, changes: { failed: 0 } }
    assert.deepEqual(forReadLevel(at('29'), read()) as unknown, before)
    const { record_files: _files, record_file_counts: _counts, ...thirteen } = before
    assert.deepEqual(forReadLevel(at('13'), read()) as unknown, thirteen)
    const { last_round: _round, ...twelve } = thirteen
    assert.deepEqual(forReadLevel(at('12'), read()) as unknown, twelve)
    const {
      extract_failure: _failure,
      fetched_from: _fetched,
      datasheet_fetch: _datasheet,
      ...ten
    } = twelve
    assert.deepEqual(forReadLevel(at('11'), read()) as unknown, ten)
    assert.deepEqual(forReadLevel(at('10'), read()) as unknown, ten)
    const { blocks_approval: _blocks, ...nine } = ten
    assert.deepEqual(forReadLevel(at('9'), read()) as unknown, nine)
    const {
      undelivered: _undelivered,
      moved_from: _from,
      moved_to: _to,
      lot_briefs: _briefs,
      ...eight
    } = nine
    assert.deepEqual(forReadLevel(at('8'), read()) as unknown, eight)
    assert.deepEqual(forReadLevel(at('7'), read()) as unknown, eight)
    const { batch_archived: _archived, waiting_truncated: _truncated, ...six } = eight
    assert.deepEqual(forReadLevel(at('6'), read()) as unknown, six)
    const five = { ...six, removed: [{ id: 'file' }], origin: { confidence: 'high' } }
    assert.deepEqual(forReadLevel(at('5'), read()) as unknown, five)
    const { refused_tool: _added, ...four } = five
    const { removed, origin, latest_round, changes } = five
    assert.deepEqual(forReadLevel(at('4'), read()) as unknown, four)
    assert.deepEqual(forReadLevel(at('3'), read()) as unknown, { ...four, details: {} })
    assert.deepEqual(forReadLevel(at('2'), read()) as unknown, {
      id: 'batch',
      details: {},
      continuation: { state: 'open' },
      sessions: read().sessions,
      removed,
      origin,
      latest_round,
      changes,
    })
    assert.deepEqual(forReadLevel(at('1'), read()) as unknown, {
      id: 'batch',
      details: {},
      continuation: { state: 'open' },
      sessions: [{ id: 'one', continuation: null }, { id: 'two' }],
      removed,
      origin,
      latest_round,
      changes,
    })
    assert.deepEqual(forReadLevel(at('0'), read()) as unknown, {
      id: 'batch',
      details: {},
      sessions: [{ id: 'one' }, { id: 'two' }],
      removed,
      origin,
      latest_round,
      changes,
    })
  })

  test('a level before an identity change keeps a lot its sessions gets none of what it adds', () => {
    const matchLot = { identity: { kind: 'operator' }, identity_revision: '2' }
    const asked = { question_id: 'q', question: {}, state: 'superseded' }
    const answer = { question_id: 'q', answer_id: 'a', steps: [] }
    const retained = { id: 'q', input_sha256: 'digest', state: 'superseded' }
    const changed = {
      lots: [matchLot],
      questions: [{ ...retained, identity_revision: '1', closure: { reason: 'invalid' } }],
      entries: [
        { ...asked, identity_revision: '1', closure: { reason: 'invalid' } },
        { answer: { ...answer, identity: { asked_under: '1', now: '2' } } },
        { change_kinds: ['identity_hold'] },
        { change_kinds: ['match', 'open_question', 'open_flag'] },
        { change_kinds: ['match_hold', 'identity'] },
      ],
    }
    assert.deepEqual(forReadLevel(at('26'), changed), changed)
    assert.deepEqual(forReadLevel(at('25'), changed) as unknown, {
      lots: [matchLot],
      questions: [retained],
      entries: [asked, { answer }, {}, {}, { change_kinds: ['match_hold', 'identity'] }],
    })
  })

  test('a level before kept outputs gets the output without what it was kept from', () => {
    const output = { id: 'k', value: { schema_version: 'research/1' } }
    const kept = { ...output, kept_from: 'p', kept_under: '4', patched_fields: ['name'] }
    assert.deepEqual(forReadLevel(at('29'), { proposals: [kept] }), { proposals: [kept] })
    assert.deepEqual(forReadLevel(at('28'), { proposals: [kept] }) as unknown, {
      proposals: [output],
    })
  })

  test('a level before kept outputs gets a record without the ones its values come from', () => {
    const record = { key: 'part:1', kept_outputs: [{ proposal_id: 'k', kept_from: 'p' }] }
    assert.deepEqual(forReadLevel(at('29'), { records: [record] }), { records: [record] })
    assert.deepEqual(forReadLevel(at('28'), { records: [record] }) as unknown, {
      records: [{ key: 'part:1' }],
    })
  })

  test('a level before the answers of an unknown effect gets none, nor their conflicts', () => {
    const sent = { certainty: 'none', remote_pks: ['42'] }
    const effects = [
      { ...sent, effect_answers: { lost: null, check: null } },
      { ...sent, conflict: 'record_kept_as_found', effect_answered_at: '2026-01-01T00:00:00.000Z' },
      { ...sent, not_sent_because: 'not_made' },
      { ...sent, conflict: 'part_missing' },
      { ...sent, unplaced: { location_pk: null } },
    ]
    assert.deepEqual(forReadLevel(at('11'), effects), effects)
    assert.deepEqual(forReadLevel(at('10'), effects) as unknown, [
      sent,
      sent,
      sent,
      effects[3],
      sent,
    ])
  })

  test('a level before released lots gets nothing of what a round did, nor its new conflict', () => {
    const round = { round_number: '1', run_id: 'r', outcome: 'not_made' }
    const value = {
      lots: [{ approved: false, last_round: { ...round, live: false } }],
      fills: [{ kind: 'part_image', last_planned: round, claimed_by: { ...round, live: true } }],
      effects: [
        { certainty: 'none', may_prepare_again: true },
        { certainty: 'none', prepared_again: { round_number: '2', run_id: null } },
        { certainty: 'none', conflict: 'earlier_stock_found' },
      ],
    }
    assert.deepEqual(forReadLevel(at('13'), value), value)
    const none = { certainty: 'none' }
    assert.deepEqual(forReadLevel(at('12'), value) as unknown, {
      lots: [{ approved: false }],
      fills: [{ kind: 'part_image' }],
      effects: [none, none, none],
    })
  })

  test('a level before a create that lost its record gets what the step itself says of it', () => {
    const deleted = { target_deleted: true }
    const round = { round_number: '1', run_id: 'r', outcome: 'not_made' }
    const value = {
      lots: [
        { last_round: { ...round, ...deleted, ruled_out_by: { kind: 'create_part', ...deleted } } },
        { last_round: { ...round, ruled_out_by: { kind: 'create_part', rejected: true } } },
      ],
      effects: [{ certainty: 'none', ...deleted, deleted_need: 'create' }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('15'), value), value)
    assert.deepEqual(forReadLevel(at('14'), value) as unknown, {
      lots: [{ last_round: { ...round, ...deleted } }, value.lots[1]],
      effects: [{ certainty: 'none', ...deleted }],
    })
  })

  test('an older level gets no item of a group it doesn’t know', () => {
    const value = {
      items: [
        { key: 'question:q', group: 'question', route: 'b/processing/examine/q' },
        { key: 'problem:f', group: 'problem', route: 'b/review/lots/l?settle=problem' },
      ],
      items_truncated: false,
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('9'), value), { ...value, items: [value.items[0]] })
  })

  test('a round goes out whole to every level, so an older page refuses it rather than hide a step', () => {
    const steps = ['create_category', 'parameter_change', 'manufacturer_datasheet', 'stock_note']
    const value = {
      effects: steps.map((kind) => ({ kind, existing_record: '81', refused_fields: ['name'] })),
      catalogue: [{ kind: 'category', name: 'Memory' }],
      catalogue_notes: [{ kind: 'similar_name', name: 'Memories' }],
    }
    for (const level of ['0', '9', '14']) {
      assert.deepEqual(forReadLevel(at(level), value), value, level)
    }
  })

  test('a list holding a value an older level doesn’t know goes out whole', () => {
    const value = {
      settling: { action: 'queued', waits_for: ['match', 'notices_settling'] },
      waiting: { action: 'queued', waits_for: ['match'] },
    }
    assert.deepEqual(forReadLevel(at('4'), value), value)
    assert.deepEqual(forReadLevel(at('3'), value) as unknown, {
      settling: { action: 'queued' },
      waiting: value.waiting,
    })
  })

  test('an older level gets no version or request of a recipe it doesn’t know', () => {
    const original = { id: 'original', recipe: null }
    const crop = { id: 'crop', recipe: { version: 'documentary-rotated-region/1' } }
    const extract = { id: 'extract', recipe: { version: 'pdf-page-extract/1' } }
    const value = { versions: [original, crop, extract], derivations: [extract] }

    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('12'), value), value)
    assert.deepEqual(forReadLevel(at('11'), value), { versions: [original, crop], derivations: [] })
  })

  test('a value an older level doesn’t know takes its field out, and only there', () => {
    const value = {
      jobs: [
        { id: 'a', blocked_code: 'retained_evidence_required' },
        { id: 'b', blocked_code: 'unsupported_processing_input' },
        { id: 'c', blocked_code: 'media_not_ready' },
        { id: 'd', blocked_code: null },
      ],
      values: [
        { source_kind: 'manufacturer_page' },
        { source_kind: 'datasheet' },
        { source_kind: 'distributor_page' },
        { kind: 'datasheet' },
      ],
    }
    assert.deepEqual(forReadLevel(at('6'), value), value)
    assert.deepEqual(forReadLevel(at('5'), value) as unknown, {
      jobs: [
        { id: 'a' },
        { id: 'b' },
        { id: 'c', blocked_code: 'media_not_ready' },
        { id: 'd', blocked_code: null },
      ],
      values: [{}, {}, { source_kind: 'distributor_page' }, { kind: 'datasheet' }],
    })
  })

  test('a record edit’s base is taken out only where an older level doesn’t know it', () => {
    const confirms = [
      { kind: 'record', operation: { op: 'set_name', value: 'New', base: 'Old' } },
      { kind: 'record', operation: { op: 'set_description', value: 'New', base: null } },
      { kind: 'record', operation: { op: 'set_mpn', mpn: 'New', base: null } },
      // A stock edit has always carried its base, and its schema requires it.
      { kind: 'lot', stock: { set: { packaging: 'Reel' }, base: { packaging: null } } },
    ]
    assert.deepEqual(forReadLevel(at('8'), confirms), confirms)
    assert.deepEqual(forReadLevel(at('7'), confirms) as unknown, [
      { kind: 'record', operation: { op: 'set_name', value: 'New' } },
      { kind: 'record', operation: { op: 'set_description', value: 'New' } },
      confirms[2],
      confirms[3],
    ])
  })

  test('where a read category sits is taken out for an older level, and a location keeps its path', () => {
    const read = {
      observations: [
        { id: 'a', model: 'category', path: 'ICs/Memory', structural: false, observed_at: 'now' },
      ],
      results: [{ kind: 'location', path: 'Shelf/Bin', structural: true }],
    }
    assert.deepEqual(forReadLevel(at('16'), read), read)
    assert.deepEqual(forReadLevel(at('15'), read) as unknown, {
      observations: [{ id: 'a', model: 'category', observed_at: 'now' }],
      results: read.results,
    })
  })

  test('a new category’s check, and a brief category’s path, are taken out for an older level', () => {
    const read = {
      draft_offers: [{ field: 'category', name: 'Diodes', category_check: 'checked' }],
      entries: [{ kind: 'vocabulary', label: 'Memory', path: 'ICs/Memory' }],
    }
    assert.deepEqual(forReadLevel(at('17'), read), read)
    assert.deepEqual(forReadLevel(at('16'), read) as unknown, {
      draft_offers: [{ field: 'category', name: 'Diodes' }],
      entries: [{ kind: 'vocabulary', label: 'Memory' }],
    })
  })

  test('that a candidate takes no company parts is taken out for an older level', () => {
    const read = { candidates: [{ kind: 'part', missing: [], company_parts_apply: false }] }
    assert.deepEqual(forReadLevel(at('19'), read), read)
    assert.deepEqual(forReadLevel(at('18'), read) as unknown, {
      candidates: [{ kind: 'part', missing: [] }],
    })
  })

  test('a missing or unreadable level is a build from before levels', () => {
    const oldest = forReadLevel(at('0'), read())
    for (const headers of [{}, at(''), at('-1'), at('3.0'), at('12345'), at('three'), at(['3'])]) {
      assert.deepEqual(forReadLevel(headers, read()), oldest, JSON.stringify(headers))
    }
  })

  test('values that are not objects pass through, and the read is not changed in place', () => {
    const value = read()
    forReadLevel(at('0'), value)

    assert.deepEqual(value, read())
    assert.isNull(forReadLevel(at('0'), null))
    assert.strictEqual(forReadLevel(at('0'), 'text'), 'text')
    assert.deepEqual(forReadLevel(at('0'), [1, null, 'a']), [1, null, 'a'])

    // A date serialises itself, so it must not be rebuilt from its entries.
    const dated = { at: new Date(0) }
    assert.strictEqual(forReadLevel(at('0'), dated).at, dated.at)
  })

  test('a build before level 18 reads neither the values a proposal used nor a brief’s', () => {
    const reliance = { fields: ['quantity'], sources: [{ kind: 'note' }] }
    const entries = [{ kind: 'facts' }]
    const value = {
      relies_on: { ...reliance, values: [{ field: 'quantity' }] },
      // The same name, on another shape an older build reads.
      conflict: { values: ['500', '480'] },
      entries: [...entries, { kind: 'values', lot_id: 'lot', values: [] }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('17'), value) as unknown, {
      relies_on: reliance,
      conflict: value.conflict,
      entries,
    })
  })

  test('a build before level 27 reads no tag Research suggested', () => {
    const output = { schema_version: 'research/1', summary: 'Found.', tags: [{ name: 'SMD' }] }
    const name = { field: 'name', value: 'LM337T' }
    const tag = { field: 'tag', value: 'SMD', tag_check: 'checked' }
    const spec = { name: 'LM337T', tags: ['Bench'] }
    const value = {
      proposals: [{ value: output, tag_checks: ['checked'] }],
      records: [{ spec, proposed_values: [name, tag] }, { proposed_values: [tag] }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    const { tags: _tags, ...untagged } = output
    // The Part's own tags stay, and a record left with no proposed value has no list of them.
    assert.deepEqual(forReadLevel(at('26'), value) as unknown, {
      proposals: [{ value: untagged }],
      records: [{ spec, proposed_values: [name] }, {}],
    })
  })

  test('a parameter named tag is read by every build, wherever it is listed', () => {
    const change = { field: 'tag', before: '1', after: '2' }
    const value = {
      nodes: [{ values: [change] }],
      proposals: [{ value: { schema_version: 'research/1', conflicts: [{ field: 'tag' }] } }],
      records: [{ proposed_values: [{ field: 'parameter', label: 'tag', value: '2' }] }],
    }
    assert.deepEqual(forReadLevel(at('26'), value), value)
  })

  test('a build before level 20 reads a record a round made without its round', () => {
    const record = { key: 'part:1', state: 'exists' }
    const value = { records: [{ ...record, made_by: { round_number: '1', outcome: 'made' } }] }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('19'), value) as unknown, { records: [record] })
  })

  test('a build before level 21 reads a new supplier without its draft', () => {
    const record = { key: 'company:supplier:draft:1', state: 'new' }
    const value = { records: [{ ...record, supplier_draft: { draft_id: '1' } }] }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('20'), value) as unknown, { records: [record] })
  })

  test('a build before level 22 reads nothing of a purchase order', () => {
    const issue = { code: 'order_exists', message: 'It has one.' }
    const value = {
      settings_intent: { value: { purchase_order: { enabled: true } } },
      preparation: { order_plan: { number: 'SO-1' } },
      issues: [{ ...issue, existing_order: { pk: '12', label: 'PO-0012' } }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('21'), value) as unknown, {
      settings_intent: { value: {} },
      preparation: {},
      issues: [issue],
    })
  })

  test('a build before level 23 reads no reason for a purchase order step that stopped', () => {
    const step = { operation_key: '1', kind: 'create_stock', outcome: 'conflict' }
    const value = { effects: [{ ...step, conflict: 'order_line_received' }] }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('22'), value) as unknown, { effects: [step] })
  })

  test('a build before level 24 isn’t told of a batch that can’t be read', () => {
    const batch = { id: '1', workflow: { lots: 2 } }
    const value = { batches: [batch, { id: '2', workflow: null }], truncated: false }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('23'), value) as unknown, {
      batches: [batch],
      truncated: false,
    })
  })

  test('a build before level 25 reads neither whether orders are available nor a round’s order', () => {
    const value = {
      target: { writes: 'owned_test', purchase_orders: true },
      runs: [{ run_id: '1', round_order: { draft_id: '2', pk: null } }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('24'), value) as unknown, {
      target: { writes: 'owned_test' },
      runs: [{ run_id: '1' }],
    })
  })

  test('a build before level 28 reads nothing of the zip for a batch’s order', () => {
    const value = {
      preparation: { id: '1', evidence_archive: { chosen: true } },
      runs: [{ run_id: '1', record_files: { total: 1, round_archive: { result: 'attached' } } }],
    }
    assert.strictEqual(forReadLevel(at(String(READ_LEVEL)), value), value)
    assert.deepEqual(forReadLevel(at('27'), value) as unknown, {
      preparation: { id: '1' },
      runs: [{ run_id: '1', record_files: { total: 1 } }],
    })
  })
})
