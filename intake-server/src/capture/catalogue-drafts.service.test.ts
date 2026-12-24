import type { CatalogueDraftChangeDto, CatalogueDraftDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { fakeManualBatch } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import {
  applyCatalogueDraftChange,
  readCatalogueDrafts,
  type CatalogueDraftState,
} from './catalogue-drafts.service.ts'

const [PASSIVES, RESISTORS, MAKER] = [testId('9', 1), testId('9', 2), testId('9', 3)]
const under = (draft_id: string) => ({ draft_id, kind: 'category' as const })
const category = (
  draft_id: string,
  name: string,
  parent: ReturnType<typeof under> | null = null,
): CatalogueDraftDto => ({ draft_id, kind: 'category', value: { name, parent } })
const maker: CatalogueDraftDto = {
  draft_id: MAKER,
  kind: 'manufacturer',
  value: { name: 'Vishay' },
}
const kind = 'catalogue_draft' as const
const rename = (draft_id: string, base: string, name: string): CatalogueDraftChangeDto => ({
  kind,
  op: 'update',
  draft_id,
  update: { kind: 'category', set: { name }, base: { name: base } },
})

function drafts(state: Partial<CatalogueDraftState> = {}) {
  const { client, tables } = fakeManualBatch()
  const owner = {
    batchId: BATCH,
    actorId: testId('a', 5),
    targetContextId: STOCK_PLAN.contextId,
  }
  let version = 1
  /** One change, each at the batch revision after the last. */
  const apply = (change: CatalogueDraftChangeDto) => {
    version += 1
    return applyCatalogueDraftChange(
      client,
      owner,
      change,
      { observations: [], specs: [], companyPartDraftIds: [], supplierNames: [], ...state },
      String(version),
    )
  }
  const create = (...added: CatalogueDraftDto[]) => apply({ kind, op: 'create', drafts: added })
  const retire = (draft_id: string, base: string) => apply({ kind, op: 'retire', draft_id, base })
  const names = async () =>
    (await readCatalogueDrafts(client, BATCH)).map((draft) => [
      (draft.value as { name: string }).name,
      draft.version,
    ])
  const kept = () => tables.capture_catalogue_draft!.length
  return { apply, create, kept, names, retire }
}

describe('catalogue-drafts.service', () => {
  test('drafts made together may name each other, and are read at their revision', async () => {
    const { create, names } = drafts()

    await create(category(PASSIVES, 'Passives'), category(RESISTORS, 'Resistors', under(PASSIVES)))
    await create(maker)

    assert.deepEqual(await names(), [
      ['Passives', '2'],
      ['Resistors', '2'],
      ['Vishay', '3'],
    ])
  })

  test('a change keeps a new version, and one that changes nothing keeps none', async () => {
    const { apply, create, kept, names } = drafts()
    await create(category(PASSIVES, 'Passives'))

    await apply(rename(PASSIVES, 'Passives', 'Passive parts'))
    assert.deepEqual(await names(), [['Passive parts', '3']])

    await apply(rename(PASSIVES, 'Passive parts', 'Passive parts'))
    assert.strictEqual(kept(), 2)
  })

  test('a change from an earlier read is refused, naming the field', async () => {
    const { apply, create, names } = drafts()
    await create(category(PASSIVES, 'Passives'))
    await apply(rename(PASSIVES, 'Passives', 'Passive parts'))

    await expect(apply(rename(PASSIVES, 'Passives', 'Parts'))).rejects.toMatchObject({
      code: 'catalogue_draft_changed',
      statusCode: 409,
      fields: ['name'],
    })
    assert.deepEqual(await names(), [['Passive parts', '3']])
  })

  test('a change must be of the draft it names, as that kind', async () => {
    const { apply, create } = drafts()
    await create(maker)

    await expect(apply(rename(MAKER, 'Vishay', 'Dale'))).rejects.toMatchObject({
      code: 'catalogue_draft_kind_changed',
    })
    await expect(apply(rename(PASSIVES, 'Passives', 'Parts'))).rejects.toMatchObject({
      code: 'catalogue_draft_not_found',
    })
  })

  test('no change may leave the drafts at odds with each other', async () => {
    const { apply, create, kept } = drafts({ supplierNames: ['Mouser'] })
    await create(category(PASSIVES, 'Passives'), category(RESISTORS, 'Resistors', under(PASSIVES)))
    const refused = async (change: Promise<void>) =>
      expect(change).rejects.toMatchObject({ statusCode: 422 })

    await refused(create(category(testId('9', 9), 'Resistors', under(PASSIVES))))
    await refused(create({ ...maker, value: { name: 'Mouser' } } as CatalogueDraftDto))
    await refused(create(category(testId('9', 9), 'Lost', under(testId('9', 8)))))
    await refused(
      apply({
        kind,
        op: 'update',
        draft_id: PASSIVES,
        update: { kind: 'category', set: { parent: under(RESISTORS) }, base: { parent: null } },
      }),
    )
    assert.strictEqual(kept(), 2)
  })

  describe('a retired draft', () => {
    test('is gone, and its identity is never used again', async () => {
      const { apply, create, names, retire } = drafts()
      await create(category(PASSIVES, 'Passives'))

      await retire(PASSIVES, '2')

      assert.deepEqual(await names(), [])
      await expect(create(category(PASSIVES, 'Passives'))).rejects.toMatchObject({
        code: 'catalogue_draft_exists',
      })
      await expect(retire(PASSIVES, '3')).rejects.toMatchObject({
        code: 'catalogue_draft_not_found',
      })
      await expect(apply(rename(PASSIVES, 'Passives', 'Parts'))).rejects.toMatchObject({
        code: 'catalogue_draft_not_found',
      })
    })

    test('must be as it was read, and used by no draft or Part', async () => {
      const spec = { category: under(RESISTORS), parameters: [], manufacturer: null }
      const { create, names, retire } = drafts({ specs: [spec as never] })
      await create(
        category(PASSIVES, 'Passives'),
        category(RESISTORS, 'Resistors', under(PASSIVES)),
      )

      await expect(retire(PASSIVES, '1')).rejects.toMatchObject({ code: 'catalogue_draft_changed' })
      for (const id of [PASSIVES, RESISTORS]) {
        await expect(retire(id, '2')).rejects.toMatchObject({ code: 'catalogue_draft_in_use' })
      }
      assert.lengthOf(await names(), 2)
    })

    test('stays while an existing Part’s new manufacturer part names it', async () => {
      const { create, retire } = drafts({ companyPartDraftIds: [MAKER] })
      await create(maker)

      await expect(retire(MAKER, '2')).rejects.toMatchObject({ code: 'catalogue_draft_in_use' })
    })
  })

  test('one create cannot use an identity twice', async () => {
    const { create, kept } = drafts()

    await expect(
      create(category(PASSIVES, 'Passives'), category(PASSIVES, 'Parts')),
    ).rejects.toMatchObject({ code: 'catalogue_draft_exists' })
    assert.strictEqual(kept(), 0)
  })
})
