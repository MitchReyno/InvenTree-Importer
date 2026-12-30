import { expect, it } from 'vitest'
import {
  DRAFT_MAKER,
  DRAFT_SUPPLIER,
  YAGEO,
  partBatch,
  withNewSupplier,
} from '#/test/existing-part'
import {
  companyChoiceValue,
  companyChoices,
  companyIdentity,
  companiesOfName,
} from './company-choices'

const makers = companyChoices(partBatch, 'manufacturer')

it('offers the companies read in the role, and drafts of that role only', () => {
  expect(makers.map(({ label }) => label)).toEqual(['Yageo (#12)', 'Vishay (#601)', 'SEEQ (new)'])
  expect(companyChoices(partBatch, 'supplier').map(({ label }) => label)).toEqual([
    'Yageo (#12)',
    'DigiKey (#602)',
  ])
  expect(makers.map(({ company }) => companyChoiceValue(company))).toEqual(
    makers.map(({ value }) => value),
  )
  expect(companyChoiceValue(null)).toBe('')
})

it('offers a new supplier while the batch has it', () => {
  const batch = withNewSupplier()

  expect(companyChoices(batch, 'supplier').at(-1)).toEqual({
    value: `draft:${DRAFT_SUPPLIER.draft_id}`,
    label: 'Rockby (new)',
    company: DRAFT_SUPPLIER,
  })
  expect(companyChoices(batch, 'manufacturer')).toEqual(makers)

  // A supplier part chosen for an existing Part isn't in the snapshot, and may be all that uses it.
  const kept = companyChoices({ ...batch, settings_intent: null }, 'supplier')
  expect(kept.map(({ label }) => label)).toEqual(['Yageo (#12)', 'DigiKey (#602)', 'Rockby (new)'])
})

it('knows a drafted company by its name, and any other by its PK', () => {
  expect(companyIdentity(partBatch, YAGEO)).toEqual({ pk: YAGEO.pk })
  expect(companyIdentity(partBatch, DRAFT_MAKER)).toEqual({ name: 'SEEQ' })
  expect(companyIdentity(withNewSupplier(), DRAFT_SUPPLIER)).toEqual({ name: 'Rockby' })
  const none = { catalogue_drafts: [], reference_drafts: [] }
  expect(companyIdentity(none, DRAFT_MAKER)).toEqual({ name: null })
  expect(companyIdentity(none, DRAFT_SUPPLIER)).toEqual({ name: null })
})

it('finds every company of a name, each as last read, and the batch’s drafts of it', () => {
  const named = (name: string, batch = partBatch) => companiesOfName(batch, 'manufacturer', name)

  expect(named(' yageo ')).toEqual([YAGEO])
  expect(named('SEEQ')).toEqual([DRAFT_MAKER])
  expect(named('Intel')).toEqual([])

  const first = partBatch.observations.find(({ id }) => id === YAGEO.observation_id)!

  const read = (id: string, pk: string, label: string) => ({ ...first, id, pk, label })

  const withReads = (...reads: (typeof first)[]) => ({
    ...partBatch,
    observations: [...partBatch.observations, ...reads],
  })

  const again = read(DRAFT_MAKER.draft_id, first.pk, 'Yageo')
  expect(named('Yageo', withReads(again))).toEqual([{ ...YAGEO, observation_id: again.id }])
  const other = read(DRAFT_SUPPLIER.draft_id, '950', 'SEEQ')
  expect(named('SEEQ', withReads(other))).toEqual([
    { ...YAGEO, observation_id: other.id, pk: '950' },
    DRAFT_MAKER,
  ])
})
