import type { PoolClient } from 'pg'
import type { CaptureObservationDto } from '@invimport/contracts'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { beforeEach, assert, describe, test, vi } from 'vitest'
import type { SettledLookup } from '#/agents/catalogue-lookup/ask.service.ts'
import type { FoundLink } from '#/agents/catalogue-lookup/lookup-model.ts'
import { ToolRefusal } from './refusal.ts'
import type { SessionToolContext } from './session-tool-context.ts'
import { readVocabularyTool } from './vocabulary-tool.service.ts'

// The session's transactions, its batch and the exchange with the web process, each with its own
// tests; this file covers what the tool asks and what it answers.
const held = vi.hoisted(() => ({
  stage: 'research',
  observations: [] as unknown[],
  asked: [] as unknown[],
  limited: false,
  settled: {} as unknown,
  /** Runs while the tool waits, outside its transactions. */
  meanwhile: () => {},
  /** Runs after each read of the batch, as another session's commit can. */
  afterRead: () => {},
}))
vi.mock('./session-envelope.service.ts', async (original) => ({
  ...(await original<object>()),
  withSession: async (
    _context: unknown,
    _token: string,
    _options: unknown,
    work: (client: PoolClient, principal: unknown) => Promise<unknown>,
  ) => {
    const answer = async () => {
      try {
        const manifest = { schema_version: 'bench-intake-input/7', stage: held.stage }
        return await work({} as PoolClient, { batchId: 'batch', manifest })
      } catch (error) {
        if (error instanceof ToolRefusal) {
          // As `refusalOutput` in session-envelope.service.ts gives it.
          const issues = error.listIssues()
          return {
            ok: false,
            error: error.code,
            message: error.message,
            ...(issues ? { issues } : {}),
            pending_inbox: 0,
          }
        }
        throw error
      }
    }
    const result = await answer()
    validate('SessionToolResult', result)
    return { result }
  },
  ok: async (_client: unknown, _principal: unknown, extra: object = {}) => ({
    ok: true,
    pending_inbox: 0,
    ...extra,
  }),
}))
vi.mock('#/capture/capture.service.ts', async (original) => ({
  ...(await original<object>()),
  observationsInTransaction: async () => {
    const read = [...held.observations]
    held.afterRead()
    return read
  },
}))
vi.mock('#/agents/catalogue-lookup/ask.service.ts', () => ({
  requestLookup: async (_client: unknown, _config: unknown, _principal: unknown, ask: unknown) => {
    held.asked.push(ask)
    return held.limited ? null : 'lookup'
  },
  settledLookup: async () => {
    held.meanwhile()
    return held.settled
  },
}))

const context = testId('9', 3)
const observed = (n: number, pk: string, more: Partial<CaptureObservationDto> = {}) => ({
  id: testId('d', n),
  model: 'category',
  pk,
  target_context_id: context,
  label: 'Memory',
  path: `ICs/Memory ${pk}`,
  structural: false,
  observed_at: '2026-12-27T00:00:00.000Z',
  ...more,
})

const lookup = (more: Partial<SettledLookup>): SettledLookup => ({
  state: 'answered',
  matches: null,
  total: null,
  observationId: null,
  templateObservationId: null,
  late: false,
  ...more,
})

const read = async (args: object) =>
  (
    await readVocabularyTool(
      { config: { targetContextId: context } } as SessionToolContext,
      'token',
      args,
    )
  ).result as {
    ok: boolean
    error?: string
    message?: string
    issues?: object[]
    vocabulary?: {
      entries: { reference: { observation_id: string } }[]
      total: number
      next_page_token?: string
    }
    inventree?: unknown
  }

describe('reading the vocabulary, and InvenTree with it', () => {
  beforeEach(() => {
    Object.assign(held, {
      stage: 'research',
      observations: [],
      asked: [],
      limited: false,
      settled: lookup({}),
      meanwhile: () => {},
      afterRead: () => {},
    })
  })

  test('only Research may', async () => {
    held.stage = 'images'
    assert.strictEqual((await read({ kind: 'category', search: 'x' })).error, 'tool_not_allowed')
  })

  test('InvenTree is searched only for the first page of a search of a kind it covers', async () => {
    held.settled = lookup({ state: 'unavailable' })
    for (const args of [
      {},
      { kind: 'category' },
      { search: 'x' },
      { kind: 'category_parameter', search: 'x' },
    ]) {
      assert.isUndefined((await read(args)).inventree)
    }
    await read({ kind: 'category', search: 'x', page_token: 'later' })
    assert.deepEqual(held.asked, [])
    assert.deepEqual((await read({ kind: 'category', search: ' mem ' })).inventree, {
      state: 'not_searched',
      reason: 'unavailable',
    })
    assert.deepEqual(held.asked, [{ model: 'category', query: 'mem' }])
  })

  test('a match has its reference once the batch holds it, unless it is parent-only', async () => {
    const found = (pk: string, structural = false) => ({
      pk,
      name: 'Memory',
      path: `ICs/Memory ${pk}`,
      structural,
    })
    // Three was read before InvenTree made it parent-only.
    held.observations = [observed(1, '1'), observed(3, '3')]
    held.settled = lookup({ matches: [found('1'), found('2'), found('3', true)], total: 9 })
    // One the operator read during the search counts too.
    held.meanwhile = () => held.observations.push(observed(2, '2'))
    const { inventree, vocabulary } = await read({ kind: 'category', search: 'memory' })
    const results = [
      { pk: '1', name: 'Memory', path: 'ICs/Memory 1', reference: testId('d', 1) },
      { pk: '2', name: 'Memory', path: 'ICs/Memory 2', reference: testId('d', 2) },
      { pk: '3', name: 'Memory', path: 'ICs/Memory 3', parent_only: true },
    ].map(({ reference, ...rest }) => ({
      ...rest,
      ...(reference
        ? {
            reference: {
              observation_id: reference,
              target_context_id: context,
              model: 'category',
              pk: rest.pk,
            },
          }
        : {}),
    }))
    assert.deepEqual(inventree, { state: 'searched', kind: 'category', results, total: 9 })
    assert.strictEqual(vocabulary?.total, 2)
  })

  test('a category read twice is given as it was last read', async () => {
    // The later read sorts first by ID and by name.
    const later = '2026-12-27T00:00:01.000Z'
    held.observations = [
      observed(2, '1', { label: 'Zeners' }),
      observed(1, '1', { observed_at: later }),
    ]
    held.settled = lookup({ observationId: testId('d', 1) })
    const { vocabulary } = await read({ kind: 'category', pk: '1' })
    assert.strictEqual(vocabulary?.entries[0]?.reference.observation_id, testId('d', 1))

    const match = { pk: '1', name: 'Memory', path: 'ICs/Memory 1', structural: false }
    held.settled = lookup({ matches: [match], total: 1 })
    const { inventree } = await read({ kind: 'category', search: 'memory' })
    const [found] = (inventree as { results: { reference: { observation_id: string } }[] }).results
    assert.strictEqual(found?.reference.observation_id, testId('d', 1))
  })

  test('a company match says when it is no manufacturer, and has its reference too', async () => {
    held.observations = [
      {
        id: testId('d', 4),
        model: 'company',
        pk: '7',
        target_context_id: context,
        label: 'Rockby',
        mapping: { kind: 'company', manufacturer: false, supplier: true },
        observed_at: '2026-12-27T00:00:00.000Z',
      },
      // A category of the same ID is another record.
      observed(5, '8'),
    ]
    held.settled = lookup({
      matches: [
        { pk: '7', name: 'Rockby', manufacturer: false, supplier: true },
        { pk: '8', name: 'Rockwell', manufacturer: true, supplier: false },
      ],
      total: 2,
    })
    const { inventree } = await read({ kind: 'company', search: 'rock' })
    assert.deepEqual(held.asked, [{ model: 'company', query: 'rock' }])
    const reference = {
      observation_id: testId('d', 4),
      target_context_id: context,
      model: 'company',
      pk: '7',
    }
    const results = [
      { pk: '7', name: 'Rockby', not_manufacturer: true, reference },
      { pk: '8', name: 'Rockwell' },
    ]
    assert.deepEqual(inventree, { state: 'searched', kind: 'company', results, total: 2 })
  })

  test('both lists show the same records, whatever another session saves meanwhile', async () => {
    const match = { pk: '2', name: 'Memory', path: 'ICs/Memory 2', structural: false }
    held.settled = lookup({ matches: [match], total: 1 })
    held.meanwhile = () => {
      held.afterRead = () => held.observations.push(observed(2, '2'))
    }
    const { vocabulary, inventree } = await read({ kind: 'category', search: 'memory' })
    const [found] = (inventree as { results: { reference?: object }[] }).results
    assert.strictEqual(vocabulary?.total, 0)
    assert.notProperty(found, 'reference')
  })

  test('one read from InvenTree is given with the reference saved for it', async () => {
    held.settled = lookup({ observationId: testId('d', 7) })
    held.meanwhile = () => held.observations.push(observed(7, '1'))
    const { vocabulary } = await read({ kind: 'category', pk: '1' })
    assert.deepEqual(held.asked, [{ model: 'category', pk: '1' }])
    assert.strictEqual(vocabulary?.entries[0]?.reference.observation_id, testId('d', 7))
  })

  test('each reason there is no reference is said', async () => {
    const said = {
      not_found: ['validation_failed', /no category 1/],
      parent_only: ['validation_failed', /only subcategories/],
      full: [
        'capacity_reached',
        /InvenTree has category 1, .* name category 1 first in your reason/,
      ],
      unavailable: ['tool_unavailable', /Carry on/],
      expired: ['tool_unavailable', /Carry on/],
    } as const
    for (const [state, [code, says]] of Object.entries(said)) {
      held.settled = lookup({ state: state as SettledLookup['state'] })
      const answer = await read({ kind: 'category', pk: '1' })
      assert.strictEqual(answer.error, code, state)
      assert.match(answer.message!, says)
    }
  })

  test('past its limit a search still gives the batch’s own, and a read is refused', async () => {
    held.limited = true
    held.observations = [observed(1, '1')]
    const searched = await read({ kind: 'category', search: 'memory' })
    assert.strictEqual(searched.vocabulary?.total, 1)
    assert.deepEqual(searched.inventree, { state: 'not_searched', reason: 'limit_reached' })
    assert.strictEqual((await read({ kind: 'category', pk: '2' })).error, 'capacity_reached')
  })

  test('a match whose reference can’t be got is still to be named', async () => {
    for (const state of ['unavailable', 'expired'] as const) {
      held.settled = lookup({ state })
      assert.match(
        (await read({ kind: 'company', pk: '7' })).message!,
        /name it first in your reason/,
      )
    }
    held.limited = true
    assert.match(
      (await read({ kind: 'company', pk: '7' })).message!,
      /name it first in your reason/,
    )
  })

  const other = { path: undefined, structural: undefined }

  const linkOf = (n: number, pk: string, category_id = '12') =>
    observed(n, pk, {
      ...other,
      model: 'category_parameter',
      label: `Category ${category_id} / template 71`,
      mapping: { kind: 'category_parameter', category_id, template_id: '71' },
    })

  const templateOf = (n: number, enabled = true) =>
    observed(n, '71', {
      ...other,
      model: 'parameter_template',
      label: 'Access Time',
      mapping: { kind: 'parameter_template', model_type: null, enabled },
    })

  test('a record the batch holds is given by ID only once InvenTree says it is still so', async () => {
    const outcome = async (more: Partial<SettledLookup>, meanwhile: object[] = []) => {
      held.observations = [observed(1, '1')]
      held.settled = lookup(more)
      held.meanwhile = () => held.observations.push(...meanwhile)
      const { vocabulary } = await read({ kind: 'category', pk: '1' })
      return vocabulary?.entries.map(({ reference }) => reference.observation_id)
    }
    assert.deepEqual(await outcome({ observationId: testId('d', 1) }), [testId('d', 1)])
    const moved = observed(2, '1', { path: 'ICs/Memories' })
    assert.deepEqual(await outcome({ observationId: moved.id }, [moved]), [testId('d', 2)])
    // A slower read by the operator, saved later, says something else.
    assert.deepEqual(await outcome({ observationId: testId('d', 1) }, [moved]), [testId('d', 1)])
    const others = ['full', 'not_found', 'parent_only', 'unavailable', 'expired'] as const
    for (const state of others) {
      assert.isUndefined(await outcome({ state }), state)
    }
    held.limited = true
    assert.isUndefined(await outcome({}))
    // The batch's own list asks InvenTree nothing, so it still has the record.
    assert.strictEqual((await read({ kind: 'category' })).vocabulary?.total, 1)
  })

  test('a link read by ID is given with its template', async () => {
    // The operator's slower read of the template was saved after the lookup's own.
    const slower = { ...templateOf(3), label: 'Speed', observed_at: '2026-12-27T00:00:01.000Z' }
    held.observations = [linkOf(1, '81'), templateOf(2), slower]
    held.settled = lookup({
      observationId: testId('d', 1),
      templateObservationId: testId('d', 2),
    })
    const { vocabulary } = await read({ kind: 'category_parameter', pk: '81' })
    assert.deepEqual(
      vocabulary?.entries.map(({ reference }) => reference.observation_id),
      [testId('d', 1), testId('d', 2)],
    )
  })

  test('a held record that InvenTree now has otherwise is given nowhere in the answer', async () => {
    const company = {
      ...other,
      model: 'company' as const,
      label: 'Acme',
      mapping: { kind: 'company' as const, manufacturer: true, supplier: false },
    }
    const template = { pk: '71', name: 'Access Time', units: 'ns', usable: true, model_type: null }
    const category = { pk: '1', name: 'Memory', path: 'ICs/Memory 1', structural: false }
    const maker = { pk: '7', name: 'Acme', manufacturer: true, supplier: false }
    const cases = [
      [
        'parameter_template',
        templateOf(1),
        template,
        [{ usable: false }, { name: 'Speed' }, { model_type: 'part.part' }],
      ],
      ['category', observed(1, '1'), category, [{ structural: true }, { path: 'ROM/Memory' }]],
      [
        'company',
        observed(1, '7', company),
        maker,
        [{ manufacturer: false }, { supplier: true }, { name: 'Acme 2' }],
      ],
    ] as const
    for (const [kind, observation, match, changes] of cases) {
      held.observations = [observation]
      const shown = async (more: object) => {
        held.settled = lookup({ matches: [{ ...match, ...more }], total: 1 })
        const { vocabulary, inventree } = await read({ kind, search: 'm' })
        const [found] = (inventree as { results: { reference?: object }[] }).results
        return [vocabulary?.total, found?.reference !== undefined]
      }
      const labelled = observation.label.toLowerCase().includes('m') ? 1 : 0
      assert.deepEqual(await shown({}), [labelled, true], kind)
      for (const change of changes) {
        assert.deepEqual(await shown(change), [0, false], JSON.stringify(change))
      }
    }
  })

  test('a search gives none of the batch’s records that InvenTree didn’t list', async () => {
    held.observations = [observed(1, '1'), observed(2, '2')]
    const match = { pk: '2', name: 'Memory', path: 'ICs/Memory 2', structural: false }
    const own = async () =>
      (await read({ kind: 'category', search: 'memory' })).vocabulary?.entries.map(
        ({ reference }) => reference.observation_id,
      )
    held.settled = lookup({ matches: [match], total: 1 })
    assert.deepEqual(await own(), [testId('d', 2)])
    // Renamed or deleted since, so the words the batch knows it by find nothing.
    held.settled = lookup({ matches: [], total: 0 })
    assert.deepEqual(await own(), [])
    held.settled = lookup({ state: 'unavailable' })
    assert.deepEqual(await own(), [testId('d', 1), testId('d', 2)])
  })

  test('a link moved since the batch read it gives no link reference', async () => {
    held.observations = [linkOf(1, '81'), templateOf(2)]
    const template = { pk: '71', name: 'Access Time', units: null, usable: true, model_type: null }
    const other = { ...template, pk: '72', name: 'Speed' }
    const listed = async (category: string, to: object) => {
      const link = { pk: '81', category, template: to, inherited: false } as FoundLink
      held.settled = lookup({ matches: [link], total: 1 })
      const { inventree } = await read({ kind: 'category_parameter', category })
      const [result] = (inventree as { results: Record<string, unknown>[] }).results
      return ['reference', 'template_reference'].filter((name) => result![name])
    }
    assert.deepEqual(await listed('12', template), ['reference', 'template_reference'])
    assert.deepEqual(await listed('40', template), ['template_reference'])
    assert.deepEqual(await listed('12', { ...template, model_type: 'part.part' }), ['reference'])
    assert.deepEqual(await listed('12', other), [])
  })

  test('a listing gives each reference that can be cited, and none of the vocabulary', async () => {
    const template = { pk: '71', name: 'Access Time', units: 'ns', usable: true, model_type: null }
    const disabled = { pk: '73', name: 'Access Mode', units: null, usable: false, model_type: null }
    held.observations = [linkOf(1, '81'), templateOf(2), linkOf(3, '82', '5')]
    held.settled = lookup({
      matches: [
        { pk: '81', category: '12', template, inherited: false },
        { pk: '83', category: '12', template: disabled, inherited: false },
        { pk: '82', category: '5', template, inherited: true },
      ],
      total: 3,
    })
    const { vocabulary, inventree } = await read({ kind: 'category_parameter', category: '12' })
    assert.isUndefined(vocabulary)
    const reference = (n: number, model: string, pk: string) => ({
      observation_id: testId('d', n),
      target_context_id: context,
      model,
      pk,
    })
    const cited = { template_reference: reference(2, 'parameter_template', '71') }
    const shown = { name: 'Access Time', template: '71', units: 'ns' }
    assert.deepEqual((inventree as { results: object[] }).results, [
      { pk: '81', ...shown, reference: reference(1, 'category_parameter', '81'), ...cited },
      { pk: '83', name: 'Access Mode', template: '73', unusable: true },
      { pk: '82', ...shown, inherited: true, ...cited },
    ])
  })

  test('without a template or link the parameter goes on without one', async () => {
    for (const state of ['full', 'unavailable'] as const) {
      held.settled = lookup({ state })
      for (const kind of ['parameter_template', 'category_parameter']) {
        const { message } = await read({ kind, pk: '7' })
        assert.match(message!, /leave the template null and list the gap/)
        assert.match(message!, /first in your gap/)
        // A template already in the batch is still worth citing without its link.
        const cites = /cite its template with a null category_mapping/.test(message!)
        assert.strictEqual(cites, kind === 'category_parameter')
      }
    }
    held.settled = lookup({ state: 'not_found' })
    const { message } = await read({ kind: 'category_parameter', category: '12' })
    assert.match(message!, /no category 12/)
  })

  test('a call InvenTree can’t take is refused before it is asked', async () => {
    for (const args of [
      { pk: '1' },
      { kind: 'category', pk: '1', search: 'memory' },
      { kind: 'category_parameter', category: '1', search: 'memory' },
      { kind: 'category', category: '1' },
      { category: '1' },
      { kind: 'category', pk: '0' },
      { kind: 'category', search: '  ' },
      { kind: 'category', search: 'a\tb' },
    ]) {
      const { error, issues } = await read(args)
      assert.strictEqual(error, 'validation_failed', JSON.stringify(args))
      assert.isNotEmpty(issues, JSON.stringify(args))
    }
    assert.deepEqual(held.asked, [])
  })
})
