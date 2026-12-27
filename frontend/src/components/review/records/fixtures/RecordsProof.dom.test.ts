import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { validate } from '@invimport/contracts'
import { examineRefusals } from '#/test/examine-server-rules'

const RECORDS = '10000000-0000-4000-8000-000000000001/review/records'
/** The first render of the whole batch page can take seconds on a loaded runner. */
const SLOW = { timeout: 5000 }

describe('the records proof page', () => {
  let proof: typeof import('./RecordsProof')

  /** Mounts the page on one record's route, as a link to the record opens it. */
  async function openRecord(route: string, label: string) {
    window.history.replaceState(null, '', `/#${RECORDS}/${route}`)
    render(createElement(proof.RecordsProof))

    return screen.findByRole('region', { name: label }, SLOW)
  }

  /** The record's "In InvenTree" value for a field, once the fixture's lookup has answered. */
  async function existingValue(record: HTMLElement, field: string) {
    const row = await within(record).findByRole('row', { name: field }, SLOW)

    return within(row).getAllByRole('cell')[1].textContent
  }

  // Loading the page and opening a record once here keeps that cost out of the tests' time.
  beforeAll(async () => {
    window.history.replaceState(null, '', '/')
    vi.resetModules()
    proof = await import('./RecordsProof')
    await existingValue(await openRecord('category/82', 'Capacitors'), 'Name')
    cleanup()
    // The first load compiles the contract validators, which outruns the default under coverage.
  }, 30_000)

  it('holds only proposals the contract takes', () => {
    const { proposals } = proof.proofExamined()

    expect(proposals).not.toHaveLength(0)
    for (const { value } of proposals) {
      validate('StageProposal', value)
    }
  })

  it('holds only Examine records the server takes', () => {
    const { batch, proposals } = proof.proofExamined()
    const kinds = new Map(proposals.map((item) => [item.id, item.value.schema_version]))
    const examined = proposals.filter(
      (item) =>
        item.value.schema_version === 'examine-identity/2' ||
        item.value.schema_version === 'examine-facts/1',
    )

    expect(examined).toHaveLength(2)
    for (const { value } of examined) {
      expect(
        examineRefusals(value as never, { ...batch, proposals: kinds }),
        value.schema_version,
      ).toEqual([])
    }
  })

  afterEach(() => {
    cleanup()
    window.history.replaceState(null, '', '/')
  })

  it("shows a mapped company's values as the fixture's InvenTree returns them", async () => {
    const yageo = await openRecord('company/manufacturer%3A12', 'Yageo')

    expect(await existingValue(yageo, 'Name')).toBe('Yageo')
    const description = within(yageo).getByRole('group', { name: 'Company description' })
    expect(within(description).getByText('Stocked supplier since 2024')).toBeVisible()
    const source = within(description).getByRole('button', { name: /^Source: InvenTree, Existing/ })
    expect(source).toBeVisible()
  })

  it("shows a mapped category's name, and the description only a company has is absent", async () => {
    const resistors = await openRecord('category/81', 'Resistors')

    expect(await existingValue(resistors, 'Name')).toBe('Resistors')
    expect(within(resistors).queryByText('Stocked supplier since 2024')).toBeNull()
  })
})
