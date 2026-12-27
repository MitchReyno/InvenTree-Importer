import { assert, describe, test } from 'vitest'
import {
  currentSchema,
  firstRow,
  objectBody,
  recordingsOf,
  schemaPath,
  type RecordedStep,
} from '#test/support/inventree-recordings.ts'

describe('inventree-1.7.8-recordings', () => {
  // Every request recorded from 1.5.0 is recorded again from 1.7.8, beside what 1.7.8 adds. Each difference the app has to follow is pinned below, so a
  // re-recording that changes one fails.

  const { cases, sequences, caseNamed, sequenceNamed } = recordingsOf('1.7.8')
  const earlier = recordingsOf('1.5.0')
  const everyStep = [
    ...cases.map((entry) => ({ name: entry.name, step: entry as RecordedStep })),
    ...sequences.flatMap(({ name, steps }) => steps.map((step) => ({ name, step }))),
  ]

  /** Either release's API token, a token header, or a local origin. */
  const LEAK =
    /inv-[A-Za-z0-9]{20,}|inv-2-[0-9a-f]+\.|Token |Bearer [\w-]{8,}|127\.0\.0\.1|localhost:\d+/

  /** The link, unlink and scan views answer 200 where the schema declares 201. */
  const BARCODE_VIEW = /^\/api\/barcode\//

  /** Recorded to prove the route is absent. */
  const ABSENT_ROUTE = '/api/stock/attachment/'

  /** A setting is named by its key, not by a number. */
  const inSchema = (path: string) =>
    schemaPath(path).replace(/^(\/api\/settings\/global\/)[A-Z_]+\//, '$1{key}/')

  const contentsOf = (step: RecordedStep) => ({
    sent: (step.request.body as { content: string }).content,
    kept: objectBody(step).content,
  })

  function assertReply(name: string, status: number, body: unknown) {
    const { response } = caseNamed(name)
    assert.deepEqual({ status: response.status, body: response.body }, { status, body }, name)
  }

  test('every fixture names its source and keeps tokens and local origins out', () => {
    for (const entry of [...cases, ...sequences]) {
      assert.match(entry.source, /InvenTree 1\.7\.8 \(API 570/, entry.name)
      assert.notMatch(JSON.stringify(entry), LEAK, entry.name)
    }
    const sample = `inv-2-${'0'.repeat(20)}.${'0'.repeat(40)}-20261227`
    assert.match(sample, LEAK)
  })

  test('the recorded server is the version of the schema in docs, and says so without a token', () => {
    const root = { server: 'InvenTree', version: '1.7.8', apiVersion: 570 }
    assert.deepEqual(caseNamed('api_root').response.body, root)
    assert.deepEqual(caseNamed('api_root_no_token').response.body, root)
    assert.strictEqual(currentSchema().version, '570')
  })

  test('every request recorded from 1.5.0 is recorded here with the same outcome', () => {
    // File names and record IDs differ between the servers, and so do the values searched for.
    const shape = ({ request, response }: RecordedStep) => {
      const url = new URL(request.path, 'http://inventree.test')
      const path = schemaPath(url.pathname).replace(/^\/media\/.*/, '/media/')
      const query = [...url.searchParams.keys()].sort()
      return { method: request.method, path, query, status: response.status }
    }
    const outcome = (steps: readonly RecordedStep[]) => steps.map(shape)
    for (const entry of earlier.cases) {
      assert.deepEqual(shape(caseNamed(entry.name)), shape(entry), entry.name)
    }
    for (const { name, steps } of earlier.sequences) {
      assert.deepEqual(outcome(sequenceNamed(name).steps), outcome(steps), name)
    }
  })

  test('each request is a schema operation, and each success status is declared', () => {
    const schema = currentSchema()
    for (const { name, step } of everyStep) {
      const { method, path } = step.request
      const declared = schema.declaredStatuses(inSchema(path), method)
      if (path === ABSENT_ROUTE || path.startsWith('/media/')) {
        assert.strictEqual(declared, undefined, name)
        continue
      }
      assert.ok(declared, `${name}: ${method} ${path} is not in the schema`)
      const status = String(step.response.status)
      if (status.startsWith('2')) {
        const expected = BARCODE_VIEW.test(path) && method === 'POST' ? '201' : status
        assert.ok(declared.includes(expected), `${name}: ${status} not declared`)
      }
    }
  })

  test('stock, Part and company records have no notes, and a stock create that sends them loses them', () => {
    const [create, read] = sequenceNamed('sequence_stock_create_notes_field').steps
    assert.ok(create && read)
    assert.strictEqual((create.request.body as { notes: string }).notes.length > 0, true)
    assert.strictEqual(create.response.status, 201)
    for (const record of [
      firstRow(create),
      objectBody(read),
      objectBody(caseNamed('stock_read')),
      objectBody(caseNamed('part_read')),
      objectBody(caseNamed('company_read')),
    ]) {
      assert.notProperty(record, 'notes')
    }
  })

  test('a note is created by a writer with only the required roles, and reads back as it was answered', () => {
    const created = caseNamed('note_create')
    const note = objectBody(created)
    assert.strictEqual(created.response.status, 201)
    assert.strictEqual(note.model_type, 'stock.stockitem')
    assert.strictEqual(note.model_id, (created.request.body as { model_id: number }).model_id)
    assert.strictEqual(note.title, 'Import notes')
    assert.strictEqual(note.primary, true)
    assert.deepEqual(objectBody(caseNamed('note_read')), note)
    assert.deepEqual(objectBody(caseNamed('note_read_after_others')), note)
    assert.strictEqual(caseNamed('note_create_by_minimal_writer').response.status, 201)
    assert.strictEqual(objectBody(caseNamed('note_create_same_title')).primary, false)
  })

  test('a note is refused without a title, over a limit, for an unknown model or without change on stock', () => {
    assertReply('note_create_without_title', 400, { title: ['This field is required.'] })
    assertReply('note_create_title_too_long', 400, {
      title: ['Ensure this field has no more than 100 characters.'],
    })
    assertReply('note_create_over_limit', 400, {
      content: ['Ensure this field has no more than 50000 characters.'],
    })
    assertReply('note_create_model_unknown', 400, { model_type: ['Content type not found'] })
    assertReply('note_create_by_reader', 403, {
      detail: 'User does not have permission to create or edit notes for this model',
    })
  })

  test('a note, like an attachment, is stored for an item that does not exist', () => {
    for (const name of ['note_create_item_missing', 'attachment_create_item_missing']) {
      const created = caseNamed(name)
      assert.strictEqual(created.response.status, 201, name)
      assert.strictEqual(objectBody(created).model_id, 99999, name)
    }
  })

  test('encoded note text is kept exactly, up to the longest the app allows', () => {
    const [markdown, encoded] = sequenceNamed('sequence_note_proposed').steps
    assert.ok(markdown && encoded)
    assert.notStrictEqual(contentsOf(markdown).kept, contentsOf(markdown).sent)
    const longest = sequenceNamed('sequence_note_longest').steps
    for (const step of [encoded, ...sequenceNamed('sequence_note_content_kept').steps]) {
      const { sent, kept } = contentsOf(step)
      assert.strictEqual(kept, sent)
    }
    for (const step of longest) {
      assert.strictEqual(step.response.status, 201)
      assert.strictEqual(objectBody(step).content, '<as sent>')
    }
  })

  test('InvenTree changes a note that is not encoded, and removes expression( from any note', () => {
    const steps = sequenceNamed('sequence_note_content_changed').steps
    const kept = steps.map((step) => contentsOf(step).kept)
    assert.deepEqual(kept, [
      '<p>1)</p>',
      '<p>reg2)</p>',
      '<p>3)</p>',
      '<p>a\nb</p>',
      '<p>a&nbsp;b</p>',
      '<p>"q"</p>',
      '<p>one<br>two</p>',
      '<p>a</p>',
      'If 5 V',
      '<p>a</p>',
      ['Null characters are not allowed.'],
    ])
  })

  test('the server offers the same currencies once its rates are loaded', () => {
    const offered = (reply: RecordedStep) =>
      Object.keys(objectBody(reply).exchange_rates as object).sort()
    const currencies = offered(caseNamed('currency_exchange'))
    assert.deepEqual(currencies, offered(earlier.caseNamed('currency_exchange')))
  })

  test('only a staff user may create a parameter template', () => {
    assertReply('template_create_by_writer_not_staff', 403, {
      detail: 'You do not have permission to perform this action.',
    })
    assert.strictEqual(caseNamed('template_create_plain').request.token, 'admin')
    assert.strictEqual(caseNamed('template_create_plain').response.status, 201)
  })

  test('a role missing view gets a refusal for some lists and an empty page for others', () => {
    for (const name of ['stock_list', 'part_list', 'company_list', 'manufacturer_part_list']) {
      assert.strictEqual(caseNamed(`${name}_without_view_role`).response.status, 403, name)
    }
    const empty = { count: 0, next: null, previous: null, results: [] }
    for (const name of ['parameter_list', 'attachment_list']) {
      assertReply(`${name}_without_view_role`, 200, empty)
    }
    // Asked for with no limit, so it isn't paged.
    assertReply('note_list_without_view_role', 200, [])
    assert.notStrictEqual(objectBody(caseNamed('parameter_list_for_part')).count, 0)
    assert.notStrictEqual(objectBody(caseNamed('part_attachment_list')).count, 0)
    assert.strictEqual(caseNamed('note_read_without_view_role').response.status, 404)
  })

  test('each filter the app sends leaves records out, and an unknown one changes nothing', () => {
    const counts = new Map<string, Map<string, number>>()
    for (const { request, response } of sequenceNamed('sequence_list_filters').steps) {
      const url = new URL(request.path, 'http://inventree.test')
      const filter = [...url.searchParams.keys()].find((key) => key !== 'limit') ?? 'none'
      const list = counts.get(url.pathname) ?? new Map<string, number>()
      list.set(filter, (response.body as { count: number }).count)
      counts.set(url.pathname, list)
    }
    assert.strictEqual(counts.size, 11)
    for (const [path, list] of counts) {
      const all = list.get('none')!
      assert.strictEqual(list.get('unknown_filter'), all, path)
      for (const [filter, count] of list) {
        if (filter !== 'none' && filter !== 'unknown_filter') {
          assert.isBelow(count, all, `${path} ${filter}`)
        }
      }
    }
    const [variants, ownOnly] = sequenceNamed('sequence_stock_variants').steps
    assert.deepEqual(variants?.response.body, { count: 1 })
    assert.deepEqual(ownOnly?.response.body, { count: 0 })
  })

  test('a sign-in token reads its user and roles, and is refused outside openid g:read', () => {
    const { steps } = sequenceNamed('sequence_sign_in_scopes')
    const statusOf = (method: string, path: string) =>
      steps.find(({ request }) => request.method === method && request.path === path)?.response
        .status
    assert.strictEqual(statusOf('GET', '/api/user/me/'), 200)
    assert.strictEqual(statusOf('GET', '/api/user/me/roles/'), 200)
    assert.strictEqual(statusOf('GET', '/api/stock/?limit=1'), 403)
    assert.strictEqual(statusOf('POST', '/api/stock/location/'), 403)
    assert.strictEqual(statusOf('POST', '/api/note/'), 403)
  })

  test('a deactivated user still identifies, and holds no role', () => {
    const [user, roles] = sequenceNamed('sequence_sign_in_deactivated_user').steps
    assert.ok(user && roles)
    assert.strictEqual(user.response.status, 200)
    assert.strictEqual(objectBody(user).is_active, false)
    assert.strictEqual(roles.response.status, 200)
    const held = Object.values(objectBody(roles).roles as Record<string, unknown>)
    assert.deepEqual(new Set(held), new Set([null]))
  })

  test("a stock item's quantity can't be changed by an edit", () => {
    assert.strictEqual(caseNamed('stock_patch_quantity').response.status, 400)
  })
})
