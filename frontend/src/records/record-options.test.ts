import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { DRAFT_MAKER, partBatch, withNewSupplier } from '#/test/existing-part'
import {
  maker,
  observationOf,
  place,
  stockedPart,
  supplier,
  template,
} from '#/test/inventree-picks'
import { id, ref } from '#/test/records-stage'
import { companyChoices } from './company-choices'
import { fittingChoices, heldRecords, unfitRecord, unreadRecords } from './record-options'

const makers = companyChoices(partBatch, 'manufacturer')

it('a held company goes by the batch’s name and InvenTree’s, and a draft by its own', () => {
  const held = heldRecords(partBatch, makers, [maker('12', 'Yageo Group')], '')
  expect(held.map(({ label, known, pk }) => [label, known.map(({ name }) => name), pk])).toEqual([
    ['Yageo (#12)', ['Yageo', 'Yageo Group'], '12'],
    ['Vishay (#601)', ['Vishay'], '601'],
    ['SEEQ (new)', ['SEEQ'], undefined],
  ])
  expect(held.at(-1)!.value).toBe(`draft:${DRAFT_MAKER.draft_id}`)
  const batch = withNewSupplier()
  const added = heldRecords(batch, companyChoices(batch, 'supplier'), [], '').at(-1)!
  expect([added.label, added.known]).toEqual(['Rockby (new)', [{ name: 'Rockby' }]])
})

it('only records outside the batch’s choices are offered from InvenTree', () => {
  const records = [maker('12', 'Yageo'), maker('7', 'Kemet'), maker('8', 'Murata')]
  expect(unreadRecords(partBatch, makers, records, ['8'])).toEqual([
    {
      value: 'inventree:7',
      known: [{ name: 'Kemet' }],
      label: 'Kemet (#7)',
      pk: '7',
      disabled: false,
      record: records[1],
    },
  ])
})

it('a company read before it had the role, or in an earlier target, is offered again', () => {
  // DigiKey (602) was read as a supplier only.
  const offered = (batch: CaptureSnapshotDto, pk: string, name: string) =>
    unreadRecords(batch, companyChoices(batch, 'manufacturer'), [maker(pk, name)], []).map(
      ({ label }) => label,
    )

  expect(offered(partBatch, '602', 'DigiKey')).toEqual(['DigiKey (#602)'])
  expect(offered({ ...partBatch, target_context_id: id(4) }, '12', 'Yageo')).toEqual([
    'Yageo (#12)',
  ])
})

it('the latest read decides whether a record still fits, except for the one chosen', () => {
  const kemet = { ...observationOf(supplier('7', 'Kemet', true), partBatch), id: id(980) }
  const since = { ...observationOf(supplier('7', 'Kemet'), partBatch), id: id(981) }
  const batch = { ...partBatch, observations: [...partBatch.observations, kemet, since] }

  const fitting = (read: CaptureSnapshotDto, value = '') =>
    fittingChoices(read, 'manufacturer', companyChoices(read, 'manufacturer'), value).map(
      (choice) => choice.value,
    )

  expect(fitting(batch)).toEqual(makers.map(({ value }) => value))
  expect(fitting(batch, kemet.id)).toContain(kemet.id)
  const regained = [...partBatch.observations, since, kemet]
  expect(fitting({ ...batch, observations: regained })).toContain(kemet.id)
  // A read in an earlier target says nothing about this one's record.
  const elsewhere = [...partBatch.observations, kemet, { ...since, target_context_id: id(4) }]
  expect(fitting({ ...batch, observations: elsewhere })).toContain(kemet.id)
})

it('a template is labelled with its units, when it has any', () => {
  const records = [template('7', 'Resistance', 'ohm'), template('8', 'Fitted')]
  expect(unreadRecords(partBatch, [], records, []).map(({ label }) => label)).toEqual([
    'Resistance · ohm (#7)',
    'Fitted (#8)',
  ])
})

it('a record read since it was listed is refused once it no longer fits', () => {
  const both = observationOf(supplier('7', 'Kemet', true), partBatch)
  const only = observationOf(supplier('7', 'Kemet'), partBatch)
  expect(unfitRecord('manufacturer', both)).toBeNull()
  expect(unfitRecord('manufacturer', only)).toBe('isn’t a manufacturer now')
  expect(unfitRecord('supplier', only)).toBeNull()

  const fits = observationOf(template('8', 'Resistance'), partBatch)
  expect(unfitRecord('parameter_template', fits)).toBeNull()
  const off = partBatch.observations.find(
    ({ id: read }) => read === ref(915, 'parameter_template').observation_id,
  )!
  expect(unfitRecord('parameter_template', off)).toBe('can’t be used for Parts now')
})

it('a location goes by its path too, and a Part by its IPN and whether it is in use', () => {
  const labels = (records: Parameters<typeof unreadRecords>[2]) =>
    unreadRecords(partBatch, [], records, []).map(({ label }) => label)

  const shelf = place('51', 'Lab/Shelf 2')
  expect(labels([shelf, place('52', 'Store')])).toEqual([
    'Shelf 2 · Lab/Shelf 2 (#51)',
    'Store (#52)',
  ])
  expect(labels([stockedPart('7', 'BC547', 'TR-9'), stockedPart('8', 'BC548', '', false)])).toEqual(
    ['BC547 · TR-9 (#7)', 'BC548 · inactive (#8)'],
  )
  const license = { ...stockedPart('9', 'Firmware'), virtual: true }
  expect(unreadRecords(partBatch, [], [license], [])).toMatchObject([
    { label: 'Firmware · virtual (#9)', disabled: true },
  ])
  const [transistor] = unreadRecords(partBatch, [], [stockedPart('7', 'BC547', 'TR-9')], [])
  expect(transistor.known).toEqual([{ name: 'BC547' }, { name: 'TR-9' }])

  const read = observationOf(shelf, partBatch)
  const batch = { ...partBatch, observations: [...partBatch.observations, read] }
  const [held] = heldRecords(batch, [{ value: read.id, label: 'Shelf 2 (#51)' }], [shelf], '')
  const named = { name: 'Shelf 2', path: 'Lab/Shelf 2' }
  expect(held.known).toEqual([named, named])
  expect([unfitRecord('location', read), unfitRecord('part', read)]).toEqual([null, null])
})

it('locations and Parts the batch has read are still told apart', () => {
  const shelves = [place('51', 'Lab/Shelf 2'), place('52', 'Store/Shelf 2')]
  const part = stockedPart('7', 'BC547', 'TR-9', false)
  const reads = [...shelves, part].map((record) => observationOf(record, partBatch))
  const batch = { ...partBatch, observations: [...partBatch.observations, ...reads] }
  const choices = reads.map((read) => ({ value: read.id, label: `${read.label} (#${read.pk})` }))

  const labels = (records: Parameters<typeof heldRecords>[2]) =>
    heldRecords(batch, choices, records, '').map(({ label }) => label)

  const placed = ['Shelf 2 · Lab/Shelf 2 (#51)', 'Shelf 2 · Store/Shelf 2 (#52)']
  expect(labels([])).toEqual([...placed, 'BC547 (#7)'])
  expect(labels([place('51', 'Attic/Shelf 2'), part])).toEqual([
    'Shelf 2 · Attic/Shelf 2 (#51)',
    placed[1],
    'BC547 · TR-9 · inactive (#7)',
  ])
})
