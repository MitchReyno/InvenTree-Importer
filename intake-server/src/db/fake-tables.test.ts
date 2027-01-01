import type { PoolClient } from 'pg'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  ne,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { assert, describe, expect, test } from 'vitest'
import { queryDatabase } from '#/db/database.ts'
import { fakeTables } from '#test/support/fake-tables.ts'

const lots = pgTable('lot', { id: integer().primaryKey(), label: text().notNull(), bag: integer() })
const bags = pgTable('bag', { id: integer().primaryKey(), label: text().notNull() })

function world() {
  const fake = fakeTables({
    lot: [
      { id: 1, label: 'a', bag: 1 },
      { id: 2, label: 'b', bag: null },
      { id: 10, label: 'c', bag: 2 },
    ],
    bag: [{ id: 1, label: 'red' }],
  })
  return { ...fake, db: queryDatabase(fake.pool as unknown as PoolClient) }
}
const ids = (rows: { id: number }[]) => rows.map((row) => row.id)

describe('fake-tables', () => {
  test('a select filters, orders and limits as its SQL says', async () => {
    const { db } = world()
    const select = () => db.select({ id: lots.id }).from(lots)

    assert.deepEqual(ids(await select().orderBy(desc(lots.id))), [10, 2, 1])
    assert.deepEqual(ids(await select().orderBy(desc(lots.id)).limit(1)), [10])
    assert.deepEqual(ids(await select().where(and(ne(lots.id, 1), isNull(lots.bag)))), [2])
    assert.deepEqual(ids(await select().where(inArray(lots.label, ['a', 'c']))), [1, 10])
    assert.deepEqual(ids(await select().where(like(lots.label, '_'))), [1, 2, 10])
    assert.deepEqual(ids(await select().where(like(lots.label, 'a%'))), [1])
    // A null is neither in a list nor out of one.
    assert.deepEqual(ids(await select().where(notInArray(lots.bag, [1]))), [10])
    assert.deepEqual(ids(await select().where(eq(lots.bag, 1)).for('update')), [1])
    assert.deepEqual(ids(await select().where(eq(lots.bag, 1)).for('no key update')), [1])
    assert.deepEqual(await select().where(inArray(lots.id, [])), [])
    const red = db.select({ id: bags.id }).from(bags).where(eq(bags.label, 'red'))
    assert.deepEqual(ids(await select().where(inArray(lots.bag, red))), [1])
    assert.deepEqual(ids(await select().where(notInArray(lots.id, red))), [2, 10])
    // Nothing is known to be out of a list that holds a null.
    const held = db.select({ bag: lots.bag }).from(lots)
    assert.deepEqual(await select().where(notInArray(lots.id, held)), [])
    assert.deepEqual(ids(await select().orderBy(asc(lots.bag))), [1, 10, 2])
    assert.deepEqual(ids(await select().orderBy(desc(lots.bag))), [2, 10, 1])
  })

  test('a left join keeps what an inner join drops', async () => {
    const { db } = world()
    const columns = { lot: lots.label, bag: bags.label }
    const outer = await db
      .select(columns)
      .from(lots)
      .leftJoin(bags, eq(bags.id, lots.bag))
      .orderBy(asc(lots.id))
    const inner = await db.select(columns).from(lots).innerJoin(bags, eq(bags.id, lots.bag))

    assert.deepEqual(outer, [
      { lot: 'a', bag: 'red' },
      { lot: 'b', bag: null },
      { lot: 'c', bag: null },
    ])
    assert.deepEqual(inner, [{ lot: 'a', bag: 'red' }])
  })

  test('a count and a maximum are taken over every row kept', async () => {
    const { db } = world()
    const highest = sql<string | null>`max(${lots.id})::text`

    assert.deepEqual(await db.select({ n: count() }).from(lots).where(isNull(lots.bag)), [{ n: 1 }])
    assert.deepEqual(await db.select({ highest }).from(lots), [{ highest: '10' }])
    assert.deepEqual(await db.select({ highest }).from(lots).where(eq(lots.id, 9)), [
      { highest: null },
    ])
  })

  test('selects joined by a union come one after the other', async () => {
    const { db } = world()
    const of = (label: string) => db.select({ id: lots.id }).from(lots).where(eq(lots.label, label))

    assert.deepEqual(ids(await of('c').unionAll(of('a')).unionAll(of('b'))), [10, 1, 2])
  })

  test('writes change the rows later reads see', async () => {
    const { db, tables } = world()

    await db.insert(lots).values({ id: 3, label: 'd' })
    await db.update(lots).set({ label: 'z' }).where(eq(lots.id, 1))
    const gone = await db.delete(lots).where(eq(lots.id, 2)).returning({ id: lots.id })

    assert.deepEqual(gone, [{ id: 2 }])
    assert.strictEqual((await db.update(lots).set({ bag: 1 }).where(eq(lots.id, 9))).rowCount, 0)
    assert.strictEqual((await db.update(lots).set({ bag: 1 }).where(eq(lots.id, 1))).rowCount, 1)
    assert.deepEqual(tables.lot, [
      { id: 1, label: 'z', bag: 1 },
      { id: 10, label: 'c', bag: 2 },
      { id: 3, label: 'd', bag: null },
    ])
  })

  test('an update works every value out from the row as it was', async () => {
    const { db, tables } = world()

    await db
      .update(lots)
      .set({ id: sql`${lots.id} + 1`, bag: sql`${lots.id} + ${lots.bag}` })
      .where(eq(lots.id, 10))

    assert.deepInclude(tables.lot!, { id: 11, label: 'c', bag: 12 })
  })

  test('a key already taken is refused, or passed over when the insert says so', async () => {
    const { db, tables } = world()
    const again = { id: 1, label: 'again' }

    await expect(db.insert(lots).values(again)).rejects.toThrow()
    await db.insert(lots).values(again).onConflictDoNothing()
    const twice = { id: 4, label: 'e' }
    await expect(db.insert(lots).values([twice, twice])).rejects.toThrow()
    assert.lengthOf(tables.lot!, 3)
  })

  test('a statement it cannot run is refused', async () => {
    const { db } = world()

    await expect(db.select({ id: sql`lower(${lots.label})` }).from(lots)).rejects.toThrow()
    await expect(db.selectDistinct({ id: lots.id }).from(lots)).rejects.toThrow()
    await expect(db.select({ id: lots.id }).from(lots).groupBy(lots.id)).rejects.toThrow()
  })

  test('the first row of each group is the one its order puts first', async () => {
    const fake = fakeTables({
      lot: [
        { id: 1, label: 'a', bag: 1 },
        { id: 2, label: 'b', bag: null },
        { id: 3, label: 'c', bag: 1 },
        { id: 4, label: 'd', bag: null },
      ],
    })
    const db = queryDatabase(fake.pool as unknown as PoolClient)
    const latest = await db
      .selectDistinctOn([lots.bag], { id: lots.id })
      .from(lots)
      .orderBy(sql`${lots.bag} ASC NULLS FIRST`, desc(lots.id))

    assert.deepEqual(ids(latest), [4, 3])
    const order = async (by: SQL) =>
      ids(await db.select({ id: lots.id }).from(lots).orderBy(by, lots.id))
    assert.deepEqual(await order(sql`${lots.bag} DESC NULLS FIRST`), [2, 4, 1, 3])
    assert.deepEqual(await order(sql`${lots.bag} DESC NULLS LAST`), [1, 3, 2, 4])
    assert.deepEqual(await order(sql`${lots.bag} ASC NULLS LAST`), [1, 3, 2, 4])
  })

  test('a case and a coalesce give the value they choose for each row', async () => {
    const { db } = world()
    const chosen = desc(sql`CASE WHEN ${lots.id} = ${2} THEN 1 ELSE 0 END`)

    assert.deepEqual(
      ids(await db.select({ id: lots.id }).from(lots).orderBy(chosen, lots.id)),
      [2, 1, 10],
    )
    const relabel = (label: string | null) =>
      db
        .update(lots)
        .set({ label: sql`coalesce(${label}, ${lots.label})` })
        .where(eq(lots.id, 1))
    await relabel(null)
    const read = () => db.select({ label: lots.label }).from(lots).where(eq(lots.id, 1))
    assert.deepEqual(await read(), [{ label: 'a' }])
    await relabel('new')
    assert.deepEqual(await read(), [{ label: 'new' }])
  })

  test('a null is distinct from a value and not from a null', async () => {
    const { db } = world()
    const other = (bag: number | null) =>
      db
        .select({ id: lots.id })
        .from(lots)
        .where(sql`${lots.bag} IS DISTINCT FROM ${bag}`)

    assert.deepEqual(ids(await other(1)), [2, 10])
    assert.deepEqual(ids(await other(null)), [1, 10])
  })

  test('a row already there is updated, by the table’s own key only', async () => {
    const { db } = world()
    const save = (target: typeof lots.id | typeof lots.label) =>
      db
        .insert(lots)
        .values({ id: 1, label: 'other', bag: null })
        .onConflictDoUpdate({ target, set: { label: 'kept' } })

    await save(lots.id)

    const read = await db.select({ label: lots.label }).from(lots).where(eq(lots.id, 1))
    assert.deepEqual(read, [{ label: 'kept' }])
    await expect(save(lots.label)).rejects.toMatchObject({
      cause: { message: 'no unique constraint matching the ON CONFLICT specification: lot' },
    })
  })

  test('a pattern with an escape is refused, not misread', async () => {
    const { db } = world()

    await expect(
      db.select({ id: lots.id }).from(lots).where(like(lots.label, 'a\\_')),
    ).rejects.toMatchObject({ cause: { message: 'fake_tables_unknown_pattern: a\\_' } })
  })
})
