import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import {
  caseNamed,
  declaredStatuses,
  firstRow,
  objectBody,
  schemaPath,
  sequenceNamed,
  sequences,
  type RecordedCase,
  type RecordedStep,
} from '#test/support/inventree-recordings.ts'

describe('inventree-1.5.0-parity-recordings', () => {
  // Recorded replies from the local InvenTree 1.5.0 that bench-effects-plan/5 and its fake are
  // built on (import-parity-with-cli task 1). The schema and leak checks for single cases run in
  // inventree-1.5.0-recordings.test.ts; this file checks the sequence steps and pins each fact the
  // design relies on, so a re-recording that changes one fails.

  const PARITY_SOURCE = /for import-parity-with-cli task 1\./

  const NSN_TAG = 'nsn:5961-00-123-4567'

  function requestBody(step: RecordedStep): Record<string, unknown> {
    const body = step.request.body
    assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body))
    return body as Record<string, unknown>
  }

  function listBody(step: RecordedStep): {
    count: number
    next: string | null
    results: Record<string, unknown>[]
  } {
    const body = objectBody(step)
    assert.deepEqual(Object.keys(body).sort(), ['count', 'next', 'previous', 'results'])
    assert.ok(Array.isArray(body.results))
    return body as { count: number; next: string | null; results: Record<string, unknown>[] }
  }

  function refusal(entry: RecordedCase): Record<string, unknown> {
    assert.strictEqual(entry.response.status, 400, entry.name)
    return objectBody(entry)
  }

  function tagsOf(step: RecordedStep): string[] {
    const tags = objectBody(step).tags
    assert.ok(Array.isArray(tags))
    return tags as string[]
  }

  test('each step of a recorded /5 sequence is a schema operation with a declared success status', () => {
    const parity = sequences.filter((entry) => PARITY_SOURCE.test(entry.source))
    assert.ok(parity.length >= 6)
    for (const entry of parity) {
      for (const [index, step] of entry.steps.entries()) {
        const label = `${entry.name}[${index}] ${step.request.method} ${step.request.path}`
        const declared = declaredStatuses(schemaPath(step.request.path), step.request.method)
        assert.ok(declared, `${label} is not in the schema`)
        assert.ok(declared.includes(String(step.response.status)), `${label}: not declared`)
      }
    }
  })

  test('category names are unique under one parent, top level included, and case counts', () => {
    const top = objectBody(caseNamed('category_create_top_level'))
    const child = objectBody(caseNamed('category_create_child'))
    assert.strictEqual(top.parent, null)
    assert.strictEqual(child.parent, top.pk)
    const duplicateWording = {
      non_field_errors: ['Duplicate names cannot exist under the same parent'],
    }
    assert.deepEqual(refusal(caseNamed('category_create_duplicate_under_parent')), duplicateWording)
    assert.deepEqual(refusal(caseNamed('category_create_duplicate_top_level')), duplicateWording)
    const otherCase = caseNamed('category_create_duplicate_other_case')
    assert.strictEqual(otherCase.response.status, 201)
    assert.strictEqual(objectBody(otherCase).parent, top.pk)
    const otherParent = caseNamed('category_create_same_name_other_parent')
    assert.strictEqual(otherParent.response.status, 201)
    assert.strictEqual(objectBody(otherParent).name, child.name)
    assert.strictEqual(objectBody(otherParent).parent, child.pk)
  })

  test('a category list for one parent holds only its direct children, and its name filter is exact', () => {
    const top = objectBody(caseNamed('category_create_top_level'))
    const child = objectBody(caseNamed('category_create_child'))
    const children = listBody(caseNamed('category_list_for_parent'))
    assert.strictEqual(children.count, 2)
    assert.strictEqual(children.next, null)
    assert.ok(children.results.every((row) => row.parent === top.pk))
    const listedChild = children.results.find((row) => row.pk === child.pk)
    assert.strictEqual(listedChild?.subcategories, 2)
    const listedTop = listBody(caseNamed('category_list_top_level_by_name')).results[0]
    assert.strictEqual(listedTop?.subcategories, 4)
    assert.ok(Number(listedTop?.subcategories) > children.count)
    const byName = listBody(caseNamed('category_list_for_parent_by_name'))
    assert.deepEqual(
      byName.results.map((row) => row.name),
      [objectBody(caseNamed('category_create_child')).name],
    )
    const byOtherCase = listBody(caseNamed('category_list_for_parent_by_name_other_case'))
    assert.deepEqual(
      byOtherCase.results.map((row) => row.name),
      [objectBody(caseNamed('category_create_duplicate_other_case')).name],
    )
    const topLevel = listBody(caseNamed('category_list_top_level_by_name'))
    assert.deepEqual(
      topLevel.results.map((row) => row.pk),
      [top.pk],
    )
  })

  test('the category, template and company name filters match whole names, not prefixes', () => {
    for (const name of [
      'category_list_for_parent_by_name_prefix',
      'template_list_by_name_prefix',
      'company_list_by_name_prefix',
    ]) {
      const page = listBody(caseNamed(name))
      assert.strictEqual(page.count, 0, name)
      assert.deepEqual(page.results, [], name)
    }
  })

  test('template creates keep units, choices and checkbox, and refuse bad units', () => {
    assert.strictEqual(objectBody(caseNamed('template_create_units')).units, 'ohm')
    assert.strictEqual(
      objectBody(caseNamed('template_create_choices')).choices,
      'Commercial, Industrial, Military',
    )
    assert.strictEqual(objectBody(caseNamed('template_create_checkbox')).checkbox, true)
    assert.deepEqual(refusal(caseNamed('template_create_units_invalid')), {
      units: ['Invalid physical unit'],
    })
    assert.deepEqual(refusal(caseNamed('template_create_checkbox_with_units')), {
      units: ['Checkbox parameters cannot have units'],
    })
  })

  test('template names are unique in any case; the name filter is exact and search ignores case', () => {
    assert.deepEqual(refusal(caseNamed('template_create_duplicate_name')), {
      name: ['Parameter Template with this Name already exists.'],
    })
    assert.deepEqual(refusal(caseNamed('template_create_duplicate_name_other_case')), {
      name: ['Parameter template name must be unique'],
    })
    const created = objectBody(caseNamed('template_create_units'))
    assert.deepEqual(
      listBody(caseNamed('template_list_by_name')).results.map((row) => row.pk),
      [created.pk],
    )
    assert.strictEqual(listBody(caseNamed('template_list_by_name_other_case')).count, 0)
    assert.deepEqual(
      listBody(caseNamed('template_search_other_case')).results.map((row) => row.pk),
      [created.pk],
    )
  })

  test('a category-template link is created once', () => {
    const link = caseNamed('category_parameter_create')
    assert.strictEqual(link.response.status, 201)
    assert.strictEqual(objectBody(link).category, requestBody(link).category)
    assert.strictEqual(objectBody(link).template, requestBody(link).template)
    assert.deepEqual(refusal(caseNamed('category_parameter_create_duplicate')), {
      non_field_errors: ['The fields category, template must make a unique set.'],
    })
  })

  test('a company name without an email is unique only in its exact case, as the name filter matches', () => {
    const maker = objectBody(caseNamed('manufacturer_create'))
    assert.strictEqual(maker.is_manufacturer, true)
    assert.strictEqual(maker.is_supplier, false)
    assert.strictEqual(maker.email, '')
    assert.deepEqual(refusal(caseNamed('manufacturer_create_duplicate_name')), {
      non_field_errors: ['The fields name, email must make a unique set.'],
    })
    const otherCase = caseNamed('manufacturer_create_duplicate_name_other_case')
    assert.strictEqual(otherCase.response.status, 201)
    assert.strictEqual(
      caseNamed('company_list_by_name_same_case').request.path.includes('is_'),
      false,
    )
    assert.deepEqual(
      listBody(caseNamed('company_list_by_name_same_case')).results.map((row) => row.pk),
      [maker.pk],
    )
    assert.strictEqual(
      caseNamed('company_list_by_name_other_case').request.path.includes('is_'),
      false,
    )
    assert.deepEqual(
      listBody(caseNamed('company_list_by_name_other_case')).results.map((row) => row.pk),
      [objectBody(otherCase).pk],
    )
  })

  test('a supplier-only company blocks a manufacturer of the same name, and only an unfiltered read finds it', () => {
    const clash = caseNamed('manufacturer_create_clashes_with_supplier')
    assert.deepEqual(refusal(clash), {
      non_field_errors: ['The fields name, email must make a unique set.'],
    })
    const found = listBody(caseNamed('company_list_by_name'))
    assert.strictEqual(found.count, 1)
    assert.strictEqual(found.results[0]?.name, requestBody(clash).name)
    assert.strictEqual(found.results[0]?.email, '')
    assert.strictEqual(found.results[0]?.is_supplier, true)
    assert.strictEqual(found.results[0]?.is_manufacturer, false)
    const filtered = caseNamed('company_list_manufacturer_by_name_supplier_only')
    assert.match(filtered.request.path, /[?&]is_manufacturer=true&/)
    assert.match(filtered.request.path, new RegExp(`[?&]name=${String(requestBody(clash).name)}&`))
    assert.strictEqual(listBody(filtered).count, 0)
  })

  test('a stock create stores every detail but tags, and replies with the price as a number', () => {
    const [create, read] = sequenceNamed('sequence_stock_create_details').steps
    assert.ok(create && read)
    const sent = requestBody(create)
    for (const row of [firstRow(create), objectBody(read)]) {
      assert.strictEqual(row.batch, sent.batch)
      assert.strictEqual(row.packaging, 'Tube, sealed')
      assert.strictEqual(row.status, 50)
      assert.strictEqual(row.status_text, 'Attention needed')
      assert.strictEqual(row.notes, sent.notes)
      assert.strictEqual(row.purchase_price, 0.35)
      assert.strictEqual(row.purchase_price_currency, 'AUD')
    }
  })

  test('a stock PATCH stores every detail', () => {
    const [before, patch, after] = sequenceNamed('sequence_stock_patch_details').steps
    assert.ok(before && patch && after)
    assert.strictEqual(objectBody(before).packaging, null)
    assert.strictEqual(objectBody(before).notes, null)
    const sent = requestBody(patch)
    for (const step of [patch, after]) {
      const row = objectBody(step)
      assert.strictEqual(row.batch, sent.batch)
      assert.strictEqual(row.packaging, sent.packaging)
      assert.strictEqual(row.status, 55)
      assert.strictEqual(row.notes, sent.notes)
      assert.strictEqual(row.purchase_price, 1.25)
      assert.strictEqual(row.purchase_price_currency, 'USD')
    }
  })

  test('the server names status codes 10, 50, 55 and 75, and an unknown code comes back as 10', () => {
    const values = objectBody(caseNamed('stock_status_codes')).values as Record<
      string,
      { key: number; label: string }
    >
    const labels = new Map(Object.values(values).map((value) => [value.key, value.label]))
    assert.strictEqual(labels.get(10), 'OK')
    assert.strictEqual(labels.get(50), 'Attention needed')
    assert.strictEqual(labels.get(55), 'Damaged')
    assert.strictEqual(labels.get(75), 'Quarantined')
    const steps = sequenceNamed('sequence_stock_status_codes').steps
    assert.strictEqual(steps.length, 6)
    for (const [index, status] of [10, 55, 75].entries()) {
      const create = steps[index * 2]
      const read = steps[index * 2 + 1]
      assert.ok(create && read)
      assert.strictEqual(firstRow(create).status, status)
      assert.strictEqual(objectBody(read).status, status)
      assert.strictEqual(objectBody(read).status_text, labels.get(status))
    }
    const unknown = caseNamed('stock_create_status_invalid')
    assert.strictEqual(requestBody(unknown).status, 51)
    assert.strictEqual(unknown.response.status, 201)
    assert.strictEqual(firstRow(unknown).status, 10)
  })

  test('packaging and batch lengths are refused, not truncated', () => {
    assert.deepEqual(refusal(caseNamed('stock_create_packaging_too_long')), {
      packaging: ['Ensure this field has no more than 50 characters.'],
    })
    assert.deepEqual(refusal(caseNamed('stock_create_batch_too_long')), {
      batch: ['Ensure this field has no more than 100 characters.'],
    })
  })

  test('a price is rounded to six places, and the currency must be one the server offers', () => {
    const precise = caseNamed('stock_create_price_too_precise')
    assert.strictEqual(requestBody(precise).purchase_price, '0.1234567')
    assert.strictEqual(precise.response.status, 201)
    assert.strictEqual(firstRow(precise).purchase_price, 0.123457)
    const stored = objectBody(caseNamed('stock_read_rounded_price'))
    assert.strictEqual(stored.pk, firstRow(precise).pk)
    assert.strictEqual(stored.purchase_price, 0.123457)
    assert.strictEqual(stored.purchase_price_currency, 'AUD')
    const offered = objectBody(caseNamed('currency_exchange'))
    assert.strictEqual(offered.base_currency, 'USD')
    assert.deepEqual(Object.keys(offered.exchange_rates as object).sort(), [
      'AUD',
      'CAD',
      'CNY',
      'EUR',
      'GBP',
      'JPY',
      'NZD',
      'USD',
    ])
    const unoffered = caseNamed('stock_create_currency_unsupported')
    const code = String(requestBody(unoffered).purchase_price_currency)
    assert.deepEqual(refusal(unoffered), {
      purchase_price_currency: [`"${code}" is not a valid choice.`],
    })
    const [create, read] = sequenceNamed('sequence_stock_price_without_currency').steps
    assert.ok(create && read)
    assert.strictEqual('purchase_price_currency' in requestBody(create), false)
    assert.strictEqual(objectBody(read).purchase_price, 0.35)
    assert.strictEqual(objectBody(read).purchase_price_currency, 'USD')
  })

  test('a tags PATCH replaces the set, a resend leaves it unchanged, and spelling follows the server', () => {
    const steps = sequenceNamed('sequence_stock_tags_replace').steps
    assert.strictEqual(steps.length, 12)
    const reads = steps.filter((step) => step.request.method === 'GET').map(tagsOf)
    const patches = steps.filter((step) => step.request.method === 'PATCH')
    const mixed = (requestBody(patches[3]!).tags as string[])[0]
    assert.ok(mixed)
    // Item B is touched first by patches[4]. A fresh item holds no tags, because a create never
    // stores them (sequence_stock_tag_writes).
    const itemB = objectBody(patches[4]!).pk
    for (const earlier of steps.slice(0, 8)) {
      assert.notStrictEqual(objectBody(earlier).pk, itemB)
    }
    assert.deepEqual(requestBody(patches[0]!).tags, [NSN_TAG, 'NOS'])
    assert.deepEqual(reads[0], ['NOS', NSN_TAG])
    assert.deepEqual(reads[1], ['NOS', NSN_TAG])
    assert.deepEqual(reads[2], ['NOS'])
    assert.deepEqual(reads[3], [mixed])
    assert.deepEqual(requestBody(patches[4]!).tags, [mixed.toUpperCase()])
    assert.deepEqual(tagsOf(patches[4]!), [mixed])
    assert.deepEqual(reads[4], [mixed])
    assert.deepEqual(reads[5], [])
  })

  test('a Part parameter PATCH replaces its value', () => {
    const [before, update, after] = sequenceNamed('sequence_parameter_update').steps
    assert.ok(before && update && after)
    assert.strictEqual(objectBody(before).data, '5%')
    assert.strictEqual(update.response.status, 200)
    assert.strictEqual(objectBody(update).data, '1%')
    assert.strictEqual(objectBody(after).data, '1%')
    assert.strictEqual(objectBody(after).model_type, 'part.part')
  })

  test('manufacturer and supplier part lists for one Part page by count and next', () => {
    for (const name of [
      'manufacturer_part_list_for_part_paged',
      'supplier_part_list_for_part_paged',
    ]) {
      const page = listBody(caseNamed(name))
      assert.strictEqual(page.count, 2, name)
      assert.strictEqual(page.results.length, 1, name)
      assert.match(String(page.next), /^http:\/\/inventree\.test\/api\/company\/part\//)
      // PartBrief declares these decimals as strings; the server sends numbers.
      const partDetail = page.results[0]?.part_detail as Record<string, unknown>
      assert.strictEqual(typeof partDetail.pricing_min, 'number', name)
      assert.strictEqual(typeof partDetail.pricing_max, 'number', name)
    }
    const complete = listBody(caseNamed('manufacturer_part_list_for_part_and_manufacturer'))
    assert.strictEqual(complete.count, complete.results.length)
    assert.strictEqual(complete.next, null)
    const empty = listBody(caseNamed('supplier_part_list_for_part_and_supplier_empty'))
    assert.strictEqual(empty.count, 0)
    assert.deepEqual(empty.results, [])
  })

  test('attachments go on manufacturer parts, supplier parts, companies and Parts, not categories or locations', () => {
    const uploads = [
      ['manufacturer_part_attachment_upload', 'manufacturerpart', 'Datasheet'],
      ['supplier_part_attachment_upload', 'supplierpart', 'Import provenance'],
      ['company_attachment_upload', 'company', 'Import archive'],
      ['part_attachment_upload_provenance', 'part', 'Import provenance'],
    ] as const
    for (const [name, modelType, comment] of uploads) {
      const entry = caseNamed(name)
      const body = objectBody(entry)
      assert.strictEqual(entry.response.status, 201, name)
      assert.strictEqual(body.model_type, modelType)
      assert.strictEqual(body.comment, comment)
      assert.strictEqual(body.is_image, false)
      assert.strictEqual(
        body.attachment,
        `/media/attachments/${modelType}/${String(body.model_id)}/${String(body.filename)}`,
      )
    }
    const listed = listBody(caseNamed('manufacturer_part_attachment_list'))
    assert.deepEqual(
      listed.results.map((row) => row.pk),
      [objectBody(caseNamed('manufacturer_part_attachment_upload')).pk],
    )
    assert.deepEqual(refusal(caseNamed('category_attachment_refused')), {
      model_type: ['"partcategory" is not a valid choice.'],
    })
    assert.deepEqual(refusal(caseNamed('location_attachment_refused')), {
      model_type: ['"stocklocation" is not a valid choice.'],
    })
  })
})
