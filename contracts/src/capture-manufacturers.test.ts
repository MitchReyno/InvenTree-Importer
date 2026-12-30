import { assert, describe, test } from 'vitest'
import { companiesNamed, editedManufacturer, manufacturersNamed } from './capture-manufacturers.ts'
import type { CaptureEditDto, CaptureObservationDto } from './capture.ts'
import { testId } from './testing/index.ts'

const company = (
  n: number,
  pk: string,
  label: string,
  change: Partial<CaptureObservationDto> = {},
): CaptureObservationDto => ({
  id: testId('8', n),
  model: 'company',
  pk,
  target_context_id: testId('c', 1),
  label,
  observed_at: '2026-12-01T00:00:00.000Z',
  mapping: { kind: 'company', manufacturer: true, supplier: false },
  ...change,
})

const named = (name: string, ...observations: CaptureObservationDto[]) =>
  manufacturersNamed({ observations }, name).map(({ id }) => id)

describe('the manufacturers a name could mean', () => {
  test('are those read as one, and suppliers likewise', () => {
    const supplier = { kind: 'company' as const, manufacturer: false, supplier: true }
    const maker = company(1, '61', 'Rockby')
    const seller = company(2, '62', 'Rockby', { mapping: supplier })
    const observations = [maker, seller]
    assert.deepEqual(companiesNamed({ observations }, 'manufacturer', 'Rockby'), [maker])
    assert.deepEqual(companiesNamed({ observations }, 'supplier', 'Rockby'), [seller])
  })

  test('are every one with it in any case, each as last read under it', () => {
    const first = company(1, '61', 'Lite-On')
    const again = company(2, '61', 'Lite-On')
    const other = company(3, '62', 'LITE-ON')
    assert.deepEqual(named(' lite-on ', first, again), [again.id])
    assert.deepEqual(named('Lite-On', first, other, again), [again.id, other.id])
    assert.deepEqual(named('Lite', first), [])
  })

  test('keep a company renamed, or no longer a manufacturer, since it was read under the name', () => {
    const first = company(1, '61', 'Lite-On')
    const supplier = { kind: 'company' as const, manufacturer: false, supplier: true }
    for (const later of [
      company(2, '61', 'Lite-On Semiconductor'),
      company(2, '61', 'Lite-On', { mapping: supplier }),
    ]) {
      assert.deepEqual(named('Lite-On', first, later), [first.id])
    }
  })

  test('leave out suppliers and other records', () => {
    assert.deepEqual(
      named(
        'Lite-On',
        company(1, '61', 'Lite-On', {
          mapping: { kind: 'company', manufacturer: false, supplier: true },
        }),
        company(2, '62', 'Lite-On', { model: 'category', mapping: { kind: 'category' } }),
      ),
      [],
    )
  })
})

describe('the manufacturer an edit gives', () => {
  const maker = { draft_id: testId('d', 1), kind: 'manufacturer' as const }
  const spec = { manufacturer: { company: maker, mpn: 'X1' } }
  const setMpn = { kind: 'record', operation: { op: 'set_mpn', company: maker } }
  const given = (change: object) => editedManufacturer(change as CaptureEditDto['change'])

  test('is found in each edit an identity answer sends', () => {
    for (const change of [
      { kind: 'start_part', spec },
      { kind: 'part', choice: { mode: 'create', spec } },
      setMpn,
      { kind: 'catalogue_draft', op: 'create', drafts: [], then: setMpn },
    ]) {
      assert.deepEqual(given(change), maker)
    }
  })

  test('is nothing for an edit that sets none', () => {
    for (const change of [
      { kind: 'lot' },
      { kind: 'part', choice: { mode: 'unset' } },
      { kind: 'record', operation: { op: 'set_name' } },
      { kind: 'catalogue_draft', op: 'create', drafts: [] },
    ]) {
      assert.isUndefined(given(change))
    }
  })
})
