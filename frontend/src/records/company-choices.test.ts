import { expect, it } from 'vitest'
import { DRAFT_MAKER, VISHAY, YAGEO, partBatch } from '#/test/existing-part'
import {
  companyChoiceValue,
  companyChoices,
  companyIdentity,
  companyNamed,
} from './company-choices'

const makers = companyChoices(partBatch, 'manufacturer')

it('offers the companies read in the role, and drafts as manufacturers only', () => {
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

it('knows a drafted company by its name, and any other by its PK', () => {
  expect(companyIdentity(partBatch, YAGEO)).toEqual({ pk: YAGEO.pk })
  expect(companyIdentity(partBatch, DRAFT_MAKER)).toEqual({ name: 'SEEQ' })
  expect(companyIdentity({ catalogue_drafts: [] }, DRAFT_MAKER)).toEqual({ name: null })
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
