import type { CatalogueModelDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  readBatchDefaults,
  resolveCreationDefaults,
  saveBatchDefaults,
} from './batch-defaults.service.ts'
import type { CatalogueReader, CatalogueRecordLookup } from './catalogue.ts'

const binding = {
  actorId: '11111111-1111-4111-8111-111111111111',
  targetId: '22222222-2222-4222-8222-222222222222',
  targetContextId: '33333333-3333-4333-8333-333333333333',
}

interface Saved {
  location: string | null
  supplier: string | null
  revision: string
}

/** The defaults table and target row, moved by the statements a save writes. */
function store(saved?: Saved, agent: { tags?: boolean; instructions?: string } = {}) {
  const state = { saved, context: binding.targetContextId }
  const row = () =>
    state.saved
      ? [
          [
            binding.actorId,
            binding.targetId,
            binding.targetContextId,
            state.saved.revision,
            state.saved.location,
            state.saved.supplier,
          ],
        ]
      : []
  const fake = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    { match: 'from "target"', reply: () => [[state.context]] },
    { match: /^select .*from "batch_defaults"/s, reply: row },
    {
      match: /^insert into "batch_defaults"/,
      reply: (values) => {
        if (state.saved) {
          return []
        }
        const [, , , revision, location, supplier] = values as string[]
        state.saved = { location: location!, supplier: supplier!, revision: String(revision) }
        return row()
      },
    },
    {
      match: /^update "batch_defaults"/,
      reply: (values) => {
        if (String(values.at(-1)) !== state.saved?.revision) {
          return []
        }
        const [revision, location, supplier] = values as (string | null)[]
        state.saved = { location: location!, supplier: supplier!, revision: String(revision) }
        return row()
      },
    },
    {
      match: 'new_batch_instructions',
      reply: () => [
        {
          location_pk: state.saved?.location ?? null,
          supplier_pk: state.saved?.supplier ?? null,
          auto_tags: agent.tags ?? null,
          instructions: agent.instructions ?? null,
        },
      ],
    },
  ])
  const wrote = () => fake.queries.some((query) => /^(insert|update)/.test(query.text))
  return { ...fake, state, wrote }
}

const location = (pk: string) => ({
  kind: 'location' as const,
  pk,
  name: 'Shelf',
  description: '',
  path: 'Room/Shelf',
  parent_pk: null,
  structural: false,
})
const supplier = (pk: string) => ({
  kind: 'supplier' as const,
  pk,
  name: 'Acme',
  description: '',
  manufacturer: false,
})

/** The catalogue finding every record asked for, except the models `answers` names. */
function catalogue(answers: Partial<Record<CatalogueModelDto, CatalogueRecordLookup>> = {}) {
  const asked: string[] = []
  const reader = {
    async record(model: CatalogueModelDto, pk: string): Promise<CatalogueRecordLookup> {
      asked.push(`${model}:${pk}`)
      const record = model === 'location' ? location(pk) : supplier(pk)
      return answers[model] ?? { status: 'found', record }
    },
  } as unknown as CatalogueReader
  return { reader, asked }
}

describe('batch-defaults.service', () => {
  test('nothing saved reads as revision 0, still fenced to the context', async () => {
    const empty = store()

    assert.deepEqual(await readBatchDefaults(empty.pool, binding, undefined), {
      revision: '0',
      location: null,
      supplier: null,
    })
    empty.state.context = 'moved'
    await expect(readBatchDefaults(empty.pool, binding, undefined)).rejects.toMatchObject({
      code: 'target_context_changed',
    })
  })

  test('each saved record is named, or said to be gone or unavailable', async () => {
    const saved = { location: '9007199254740993', supplier: '2', revision: '4' }
    const gone = catalogue({ supplier: { status: 'not_found' } })

    assert.deepEqual(await readBatchDefaults(store(saved).pool, binding, gone.reader), {
      revision: '4',
      location: { pk: '9007199254740993', label: 'Shelf', status: 'found' },
      supplier: { pk: '2', label: null, status: 'not_found' },
    })
    assert.deepEqual(gone.asked, ['location:9007199254740993', 'supplier:2'])
    const offline = await readBatchDefaults(store(saved).pool, binding, undefined)
    assert.strictEqual(offline.location!.status, 'unavailable')
  })

  test('a context that rotates during the lookups gives no answer', async () => {
    const moving = store({ location: '1', supplier: null, revision: '1' })
    const reader = {
      async record() {
        moving.state.context = 'moved'
        return { status: 'found', record: location('1') }
      },
    } as unknown as CatalogueReader

    await expect(readBatchDefaults(moving.pool, binding, reader)).rejects.toMatchObject({
      code: 'target_context_changed',
    })
  })

  test('a first save writes revision 1, and the next replaces it as revision 2', async () => {
    const saves = store()
    const { reader } = catalogue()
    const first = await saveBatchDefaults(
      saves.pool,
      binding,
      { expected_revision: '0', location_pk: '1', supplier_pk: '2' },
      reader,
    )
    const second = await saveBatchDefaults(
      saves.pool,
      binding,
      { expected_revision: '1', location_pk: '1', supplier_pk: null },
      reader,
    )

    assert.deepEqual([first.revision, first.supplier!.label], ['1', 'Acme'])
    assert.deepEqual([second.revision, second.supplier], ['2', null])
  })

  test('a stale save is a conflict before the catalogue is asked', async () => {
    const saves = store({ location: '1', supplier: null, revision: '3' })
    const { reader, asked } = catalogue()

    for (const expected of ['0', '2', '4']) {
      const input = { expected_revision: expected, location_pk: '1', supplier_pk: null }
      await expect(saveBatchDefaults(saves.pool, binding, input, reader)).rejects.toMatchObject({
        code: 'revision_conflict',
        statusCode: 412,
      })
    }
    assert.deepEqual(asked, [])
    assert.isFalse(saves.wrote())
  })

  test('a save that lands during the lookup makes this one a conflict', async () => {
    const saves = store({ location: '1', supplier: null, revision: '3' })
    const reader = {
      async record() {
        saves.state.saved = { location: '7', supplier: null, revision: '4' }
        return { status: 'found', record: location('1') }
      },
    } as unknown as CatalogueReader
    const input = { expected_revision: '3', location_pk: '1', supplier_pk: null }

    await expect(saveBatchDefaults(saves.pool, binding, input, reader)).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    assert.strictEqual(saves.state.saved!.location, '7')
  })

  test('a newly chosen record must be found; one already saved may have gone', async () => {
    const saved = { location: '1', supplier: null, revision: '3' }
    const input = { expected_revision: '3', location_pk: '1', supplier_pk: null }
    const gone = catalogue({ location: { status: 'not_found' } }).reader
    const down = catalogue({ location: { status: 'unavailable' } }).reader

    assert.strictEqual(
      (await saveBatchDefaults(store(saved).pool, binding, input, gone)).location!.status,
      'not_found',
    )
    const changed = { ...input, location_pk: '8' }
    for (const [reader, code, statusCode] of [
      [gone, 'batch_default_not_found', 422],
      [down, 'catalogue_unavailable', 503],
      [undefined, 'catalogue_unavailable', 503],
    ] as const) {
      const saves = store(saved)
      await expect(saveBatchDefaults(saves.pool, binding, changed, reader)).rejects.toMatchObject({
        code,
        statusCode,
      })
      assert.isFalse(saves.wrote())
    }
  })

  test('a new batch copies the records found and notes each one left out', async () => {
    const saved = { location: '1', supplier: '2', revision: '3' }
    const agent = { tags: true, instructions: 'Check the reels.' }
    const complete = await resolveCreationDefaults(
      store(saved, agent).pool,
      binding,
      catalogue().reader,
    )

    assert.deepEqual(complete, {
      location: location('1'),
      supplier: supplier('2'),
      autoTags: true,
      instructions: 'Check the reels.',
      notices: [],
    })
    const partial = catalogue({
      location: { status: 'not_found' },
      supplier: { status: 'unavailable' },
    })
    assert.deepEqual(await resolveCreationDefaults(store(saved).pool, binding, partial.reader), {
      autoTags: false,
      instructions: '',
      notices: [
        { field: 'location', code: 'default_not_found' },
        { field: 'supplier', code: 'default_unavailable' },
      ],
    })
  })

  test('with nothing saved a new batch copies nothing and has nothing to note', async () => {
    const { reader, asked } = catalogue()

    assert.deepEqual(await resolveCreationDefaults(store().pool, binding, reader), {
      autoTags: false,
      instructions: '',
      notices: [],
    })
    assert.deepEqual(asked, [])
  })
})
