import { expect, it } from 'vitest'
import {
  DRAFT_MAKER,
  DRAFT_SUPPLIER,
  VISHAY,
  YAGEO,
  partBatch,
  withNewSupplier,
} from '#/test/existing-part'
import {
  companyChoiceValue,
  companyChoices,
  companyIdentity,
  companyNamed,
} from './company-choices'

const makers = companyChoices(partBatch, 'manufacturer')

it('offers the companies read in the role, and drafts of that role only', () => {
  expect(makers.map(({ label }) => label)).toEqual(['Yageo', 'Vishay', 'SEEQ (new)'])
  expect(companyChoices(partBatch, 'supplier').map(({ label }) => label)).toEqual([
    'Yageo',
    'DigiKey',
  ])
  expect(makers.map(({ company }) => companyChoiceValue(company))).toEqual(
    makers.map(({ value }) => value),
  )
  expect(companyChoiceValue(null)).toBe('')
})

it('offers a new supplier while something uses it, or this Part already chose it', () => {
  const batch = withNewSupplier()

  const labels = (chosen?: typeof DRAFT_SUPPLIER, of = batch) =>
    companyChoices(of, 'supplier', chosen).map(({ label }) => label)

  expect(companyChoices(batch, 'supplier').at(-1)).toEqual({
    value: `draft:${DRAFT_SUPPLIER.draft_id}`,
    label: 'Rockby (new)',
    company: DRAFT_SUPPLIER,
  })
  expect(labels(DRAFT_SUPPLIER)).toEqual(['Yageo', 'DigiKey', 'Rockby (new)'])
  expect(companyChoices(batch, 'manufacturer')).toEqual(makers)

  const unused = { ...batch, settings_intent: null }
  expect(labels(undefined, unused)).toEqual(['Yageo', 'DigiKey'])
  expect(labels(DRAFT_SUPPLIER, unused)).toEqual(['Yageo', 'DigiKey', 'Rockby (new)'])
  expect(labels(DRAFT_SUPPLIER, partBatch)).toEqual(['Yageo', 'DigiKey'])
})

it('knows a drafted company by its name, and any other by its PK', () => {
  expect(companyIdentity(partBatch, YAGEO)).toEqual({ pk: YAGEO.pk })
  expect(companyIdentity(partBatch, DRAFT_MAKER)).toEqual({ name: 'SEEQ' })
  expect(companyIdentity(withNewSupplier(), DRAFT_SUPPLIER)).toEqual({ name: 'Rockby' })
  const none = { catalogue_drafts: [], reference_drafts: [] }
  expect(companyIdentity(none, DRAFT_MAKER)).toEqual({ name: null })
  expect(companyIdentity(none, DRAFT_SUPPLIER)).toEqual({ name: null })
})

it('finds a company by name only when one company has it', () => {
  expect(companyNamed(makers, 'Yageo')).toEqual(YAGEO)
  expect(companyNamed(makers, 'SEEQ')).toEqual(DRAFT_MAKER)
  expect(companyNamed(makers, 'Intel')).toBeUndefined()
  expect(companyNamed(makers, undefined)).toBeUndefined()
  const reread = { ...YAGEO, observation_id: VISHAY.observation_id }
  const twice = [...makers, { value: 'again', label: 'Yageo', company: reread }]
  expect(companyNamed(twice, 'Yageo')).toEqual(reread)
  const another = [...makers, { value: 'other', label: 'Yageo', company: VISHAY }]
  expect(companyNamed(another, 'Yageo')).toBeUndefined()
})
