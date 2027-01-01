import { expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { DRAFT_MAKER, partBatch, withNewSupplier } from '#/test/existing-part'
import { maker, observationOf, supplier, template } from '#/test/inventree-picks'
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
