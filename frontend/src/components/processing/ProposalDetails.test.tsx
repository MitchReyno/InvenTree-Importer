import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type {
  ProcessingRelianceDto,
  SessionHistoryDetailsDto,
  SessionHistoryEntryDto,
} from '@invimport/contracts'
import { render } from '#/test/render'
import { examinedFacts, examinedFactsInConflict, examineIds } from '#/test/examine-records'
import { researchedPart } from '#/test/research-records'
import { batchHref } from '#/navigation/batch-route'
import { ProposalDetails } from './ProposalDetails'

const details = {
  kind: 'proposal',
  proposal_id: examineIds.facts,
  proposal: examinedFacts,
  currentness: { state: 'current' },
  cited_observations: [
    {
      id: examineIds.label,
      revision: '2',
      region: { kind: 'lines', from_line: 1, to_line: 1 },
      readings: { markings: ['LM337T'] },
    },
  ],
} as Extract<SessionHistoryDetailsDto, { kind: 'proposal' }>

const entry = {
  id: 'outbox:a:3',
  at: '2026-12-20T10:42:00.000Z',
  who: 'agent',
  attempt: 1,
  summary: 'Proposed the lot’s facts',
  links: [
    {
      kind: 'capture_evidence',
      evidence_id: examineIds.evidence,
      version_id: examineIds.version,
      page: 1,
      label: 'Reel label',
    },
  ],
  details,
} as SessionHistoryEntryDto

it('shows a facts record’s values with compact chips listing their sources, and a field it could not tell', async () => {
  const user = userEvent.setup()
  render(
    <ProposalDetails
      entry={entry}
      details={details}
      context={{ batchId: 'b', jobId: 'j', step: 'examine' }}
    />,
  )

  const quantity = screen.getByRole('button', {
    name: 'Quantity: Medium confidence, 1 source. Show details.',
  })
  expect(quantity).toHaveTextContent(/^Medium1$/)
  expect(
    screen.getByRole('button', { name: 'Date code: could not determine. Show why.' }),
  ).toBeVisible()
  expect(screen.getByText('The code is scratched off.')).toBeVisible()

  await user.click(quantity)
  const popover = await screen.findByRole('dialog', { name: 'Quantity: confidence and sources' })
  expect(within(popover).getByRole('link', { name: /Reel label/ })).toBeVisible()
})

it('says beside a new category that InvenTree wasn’t checked for it', () => {
  const unchecked = { ...details, proposal: researchedPart, category_check: 'unchecked' as const }
  render(
    <ProposalDetails
      entry={{ ...entry, details: unchecked } as SessionHistoryEntryDto}
      details={unchecked as typeof details}
      context={{ batchId: 'b', jobId: 'j', step: 'research' }}
    />,
  )
  expect(screen.getByText(/Linear regulators \(new\)/)).toHaveTextContent(
    /Not checked against InvenTree/,
  )
})

it('lists each value in conflict with its own sources', async () => {
  const user = userEvent.setup()
  const conflicted = { ...details, proposal: examinedFactsInConflict }
  render(
    <ProposalDetails
      entry={{ ...entry, details: conflicted } as SessionHistoryEntryDto}
      details={conflicted}
      context={{ batchId: 'b', jobId: 'j', step: 'examine' }}
    />,
  )

  await user.click(
    screen.getByRole('button', {
      name: 'Quantity: Medium confidence, sources conflict, 2 different values. Show details.',
    }),
  )
  const popover = await screen.findByRole('dialog', { name: 'Quantity: confidence and sources' })
  const values = within(
    within(popover).getByRole('list', { name: 'Values in conflict' }),
  ).getAllByRole('listitem')

  expect(values.map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^500 · shown: .*Reel label/),
    '50 · the alternative: LM337T',
  ])
})

it('names each observation it relies on by its reading, linked to Examine, and one that changed or left', () => {
  const pixels = {
    kind: 'pixels' as const,
    x: 1,
    y: 1,
    width: 9,
    height: 9,
    source_width: 100,
    source_height: 100,
  }

  const observation = (id: string, revision: string, text: string) => ({
    id,
    revision,
    region: pixels,
    readings: { markings: [text], text },
  })

  const show = (observations: ReturnType<typeof observation>[]) => {
    const cited = { ...details, cited_observations: observations }
    const { unmount } = render(
      <ProposalDetails
        entry={{ ...entry, details: cited } as SessionHistoryEntryDto}
        details={cited}
        context={{ batchId: 'b', jobId: 'j', step: 'examine' }}
      />,
    )
    const text = screen.getAllByRole('listitem').map((item) => item.textContent)
    const links = screen.queryAllByRole('link', { name: /LM337T|2341/ })
    const hrefs = links.map((link) => link.getAttribute('href'))
    unmount()
    return { text, hrefs }
  }

  const examine = batchHref('b', { tab: 'processing', step: 'examine' })
  expect(
    show([observation(examineIds.label, '2', 'LM337T'), observation(examineIds.body, '1', '2341')]),
  ).toEqual({ text: expect.arrayContaining(['LM337T', '2341']), hrefs: [examine, examine] })
  expect(show([observation(examineIds.label, '3', 'LM337T')]).text).toEqual(
    expect.arrayContaining(['Changed since; now readsLM337T', 'No longer in the batch']),
  )
})

it('says which of the lot’s values a Research record used, and nothing when it named none', () => {
  const show = (values?: ProcessingRelianceDto['values']) => {
    const proposal = {
      ...researchedPart,
      relies_on: { ...researchedPart.relies_on, ...(values ? { values } : {}) },
    }
    const researched = { ...details, proposal }
    const { unmount } = render(
      <ProposalDetails
        entry={{ ...entry, details: researched } as SessionHistoryEntryDto}
        details={researched}
        context={{ batchId: 'b', jobId: 'j', step: 'research' }}
      />,
    )
    const used = screen.queryByText(/^Used the lot’s/)?.textContent
    unmount()
    return used
  }

  const lot_id = researchedPart.subject_id
  expect(
    show([
      { lot_id, field: 'quantity', ref: 'a'.repeat(64) },
      { lot_id, field: 'date_code', ref: 'b'.repeat(64) },
    ]),
  ).toBe('Used the lot’s quantity, date code.')
  expect(show()).toBeUndefined()
})

it('lists a Research record’s values, each with its level and the sources it cites', async () => {
  const user = userEvent.setup()
  const researched = { ...details, proposal: researchedPart }
  render(
    <ProposalDetails
      entry={{ ...entry, details: researched } as SessionHistoryEntryDto}
      details={researched}
      context={{ batchId: 'b', jobId: 'j', step: 'research' }}
    />,
  )

  expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
    'Manufacturer',
    'MPN',
    'Category',
    'Name',
    'Type',
    'Description',
    'Output voltage',
  ])
  await user.click(
    screen.getByRole('button', {
      name: 'Output voltage: Medium confidence, sources conflict, 2 different values. Show details.',
    }),
  )
  const popover = await screen.findByRole('dialog', {
    name: 'Output voltage: confidence and sources',
  })
  expect(popover).toHaveTextContent('-37 V · shown: LM337 datasheet ↗ agent-reported')
  expect(within(popover).getByRole('link', { name: /LM337 datasheet/ })).toHaveAttribute(
    'href',
    'https://example.com/lm337.pdf',
  )
})

it('says what a kept output was kept from, and leads to it while it is loaded', async () => {
  const kept = {
    ...details,
    proposal: researchedPart,
    kept_from: examineIds.facts,
    kept_under: '4',
    patched_fields: ['name'],
  }
  const showEntry = vi.fn()

  const show = (shown: typeof details, loaded = true) =>
    render(
      <ProposalDetails
        entry={{ ...entry, details: shown } as SessionHistoryEntryDto}
        details={shown}
        context={{
          batchId: 'b',
          jobId: 'j',
          step: 'research',
          showEntry,
          outputEntry: (id) => (loaded && id === examineIds.facts ? 'outbox:a:2' : undefined),
        }}
      />,
    )

  const words =
    'Kept from an earlier output after the lot’s identity changed (identity revision 4). Changed: name.'
  const { container, unmount } = show(kept)
  expect(container).toHaveTextContent(words)
  await userEvent.click(screen.getByRole('button', { name: 'an earlier output' }))
  expect(showEntry.mock.calls).toEqual([['outbox:a:2']])
  unmount()

  const older = show(kept, false)
  expect(older.container).toHaveTextContent(words)
  expect(screen.queryByRole('button', { name: 'an earlier output' })).toBeNull()
  older.unmount()

  expect(show({ ...details, proposal: researchedPart }).container).not.toHaveTextContent(
    'Kept from',
  )
})
