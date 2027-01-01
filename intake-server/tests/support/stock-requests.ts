import type { ManualFixture } from './manual.ts'

const sentTo = async (fixture: ManualFixture, path: string) =>
  (await fixture.fake.records())
    .filter((row) => row.method === 'POST' && row.path === path)
    .map((row) => JSON.parse(row.body.toString('utf8')) as Record<string, unknown>)

/** The bodies of the stock creates InvenTree was sent, in order. */
export const stockCreates = (fixture: ManualFixture) => sentTo(fixture, '/api/stock/')

/** The bodies of the barcode links InvenTree was sent, in order. */
export const barcodeLinks = (fixture: ManualFixture) => sentTo(fixture, '/api/barcode/link/')
