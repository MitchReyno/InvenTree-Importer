import { assert, describe, test } from 'vitest'
import type { VocabularyKindDto } from '@invimport/contracts'
import missingCompany from '#test/fixtures/inventree-1.7.8/company_read_missing.json' with { type: 'json' }
import linkList from '#test/fixtures/inventree-1.7.8/category_parameter_list.json' with { type: 'json' }
import linkRead from '#test/fixtures/inventree-1.7.8/category_parameter_read.json' with { type: 'json' }
import templateRead from '#test/fixtures/inventree-1.7.8/template_read.json' with { type: 'json' }
import templateSearch from '#test/fixtures/inventree-1.7.8/template_search_as_the_app_sends_it.json' with { type: 'json' }
import { useSystemClock } from '#test/support/clocks.ts'
import { inventreeLookups } from './inventree.service.ts'
import { lookupReaders } from './readers.service.ts'

useSystemClock()

const unexpected = async (): Promise<Response> => {
  throw new Error('not read')
}

/** What a read of record 999 comes to when InvenTree's address answers with `body`. */
function read(kind: VocabularyKindDto, body: string | null, status = 404) {
  const readers = lookupReaders({
    targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
    list: unexpected,
    matchList: unexpected,
    read: async () => new Response(body, { status }),
  })
  return inventreeLookups(readers).read(kind, '999')
}

/** Why a read was refused: the lookup's own error, never one this test caused. */
const refusal = async (outcome: Promise<unknown>) =>
  outcome.then(
    () => 'answered',
    (error: Error) => error.message,
  )

describe('a record InvenTree’s address answers 404 for', () => {
  const missing = JSON.stringify(missingCompany.response.body)
  const noCategory = missing.replace('Company', 'PartCategory')

  test('is missing when InvenTree says so', async () => {
    assert.strictEqual(await read('company', missing), 'not_found')
    assert.strictEqual(await read('category', noCategory), 'not_found')
    const noTemplate = missing.replace('Company', 'ParameterTemplate')
    assert.strictEqual(await read('parameter_template', noTemplate), 'not_found')
    const noLink = missing.replace('Company', 'PartCategoryParameterTemplate')
    assert.strictEqual(await read('category_parameter', noLink), 'not_found')
  })

  test('is not known to be missing when anything else answers', async () => {
    const pages = [
      '<html><body>404 Not Found</body></html>',
      '{}',
      '',
      null,
      JSON.stringify({ detail: 'Not found.' }),
      'x'.repeat(70_000),
    ]
    for (const page of pages) {
      assert.strictEqual(await refusal(read('company', page)), 'company_read_unavailable')
      assert.strictEqual(await refusal(read('category', page)), 'category_read_unavailable')
      for (const kind of ['parameter_template', 'category_parameter'] as const) {
        assert.notStrictEqual(await refusal(read(kind, page)), 'answered')
      }
    }
    assert.strictEqual(await refusal(read('company', noCategory)), 'company_read_unavailable')
    assert.strictEqual(await refusal(read('company', missing, 503)), 'company_read_unavailable')
  })

  test('a numeric search reads only the list, so nothing else can lose its matches', async () => {
    const row = { pk: 7, name: '18650', pathstring: 'Batteries/18650', description: '' }
    const results = [{ ...row, parent: null, structural: false }]
    const page = { count: 1, next: null, previous: null, results }
    const { search } = inventreeLookups(
      lookupReaders({
        targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
        list: async () => Response.json(page),
        matchList: unexpected,
        read: unexpected,
      }),
    )
    const { matches } = await search('category', '18650')
    assert.deepEqual(
      matches.map(({ pk }) => pk),
      ['7'],
    )
  })
})

describe('InvenTree 1.7.8’s own replies for templates and links', () => {
  const { read, links, search } = inventreeLookups(
    lookupReaders({
      targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
      list: unexpected,
      matchList: async ({ kind }) =>
        Response.json(
          (kind === 'list_category_parameters' ? linkList : templateSearch).response.body,
        ),
      read: async ({ kind }) => {
        if (kind === 'get_category') {
          const [{ category_detail: category }] = linkList.response.body.results
          return Response.json(category)
        }
        return Response.json(
          (kind === 'get_category_parameter' ? linkRead : templateRead).response.body,
        )
      },
    }),
  )
  const template = {
    pk: '2',
    name: 'bi085-recording-resistance',
    units: 'ohm',
    usable: true,
    model_type: null,
  }

  test('are listed and searched', async () => {
    assert.deepEqual(await links('2'), {
      matches: [{ pk: '1', category: '2', template, inherited: false }],
      total: 1,
    })
    assert.deepEqual(await search('parameter_template', 'resistance'), {
      matches: [template],
      total: 1,
    })
  })

  test('are read as the operator’s reads are', async () => {
    assert.deepEqual(await read('category_parameter', '1'), [
      {
        model: 'category_parameter',
        pk: '1',
        label: 'Category 2 / template 2',
        mapping: { kind: 'category_parameter', category_id: '2', template_id: '2' },
      },
      {
        model: 'parameter_template',
        pk: '2',
        label: 'bi085-recording-resistance',
        mapping: { kind: 'parameter_template', model_type: null, enabled: true },
      },
    ])
  })

  test('one for another model is unusable, not unread', async () => {
    const other = { ...templateRead.response.body, model_type: 'build.build' }
    const forBuilds = lookupReaders({
      targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
      list: unexpected,
      matchList: unexpected,
      read: async () => Response.json(other),
    })
    assert.strictEqual(
      await inventreeLookups(forBuilds).read('parameter_template', '2'),
      'unusable',
    )
  })
})
