import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RecordSourcesDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { ConflictList, SourceList } from './ValueSources'

const BATCH = '00000000-0000-4000-8000-000000000001'
const OBSERVATION = '00000000-0000-4000-8000-000000000002'
const NOTE = '00000000-0000-4000-8000-000000000003'
const EVIDENCE = '00000000-0000-4000-8000-000000000004'
const VERSION = '00000000-0000-4000-8000-000000000005'
const QUESTION = '00000000-0000-4000-8000-000000000006'
const PROPOSAL = '00000000-0000-4000-8000-000000000007'

const known = {
  batchId: BATCH,
  observations: [{ id: OBSERVATION, revision: '3', words: 'RES 10K 1%', crop: true }],
  notes: [{ id: NOTE, text: 'From the drawer marked 10K' }],
}

describe('SourceList', () => {
  it('lists each source by kind, with an observation’s reading and crop, each opening its evidence', () => {
    const entries: RecordSourcesDto['entries'] = [
      { kind: 'observation', evidence_observation_id: OBSERVATION, revision: '3' },
      { kind: 'photo', evidence_id: EVIDENCE, version_id: VERSION },
      { kind: 'note', note_id: NOTE },
      { kind: 'answer', inbox_item_id: QUESTION },
      { kind: 'web_page', url: 'https://example.com/lm337.pdf', title: 'LM337 datasheet' },
    ]
    render(<SourceList known={known} entries={entries} />)
    const items = within(screen.getByRole('list', { name: 'Sources' })).getAllByRole('listitem')

    expect(items.map((item) => item.textContent)).toEqual([
      'ObservationRES 10K 1%',
      'PhotoOpen in Capture',
      'NoteFrom the drawer marked 10K',
      'AnswerYour answer or reply',
      'Web pageLM337 datasheet · agent-reported',
    ])
    expect(
      within(items[0]!).getByRole('img', { name: 'Crop of the observation: RES 10K 1%' }),
    ).toBeInTheDocument()
    expect(within(items[0]!).getByRole('link')).toHaveAttribute(
      'href',
      batchHref(BATCH, { tab: 'processing', step: 'examine' }),
    )
    expect(within(items[1]!).getByRole('link')).toHaveAttribute(
      'href',
      batchHref(BATCH, { tab: 'capture', photoId: EVIDENCE }),
    )
    expect(within(items[4]!).getByRole('link')).toHaveAttribute(
      'href',
      'https://example.com/lm337.pdf',
    )
  })

  it('says when a source is no longer in the batch', () => {
    render(
      <SourceList
        known={{ batchId: BATCH, observations: [], notes: [] }}
        entries={[{ kind: 'observation', evidence_observation_id: OBSERVATION, revision: '1' }]}
      />,
    )

    expect(screen.getByRole('listitem')).toHaveTextContent('ObservationNo longer in the batch')
  })

  it('says when a reading has changed since the value cited it, without its old crop', () => {
    render(
      <SourceList
        known={known}
        entries={[{ kind: 'observation', evidence_observation_id: OBSERVATION, revision: '2' }]}
      />,
    )
    const item = screen.getByRole('listitem')

    expect(item).toHaveTextContent('ObservationChanged since; now readsRES 10K 1%')
    expect(within(item).queryByRole('img')).not.toBeInTheDocument()
  })
})

describe('ConflictList', () => {
  it('lists the shown value first, then each other value once with every step that gave it', () => {
    render(
      <ConflictList
        known={known}
        shown={{ value: 'LM337T', step: 'research', entries: [] }}
        others={[
          {
            value: 'LM317T',
            from: [
              { step: 'examine', proposal_id: PROPOSAL, alternative: false, sources: [] },
              { step: 'research', proposal_id: PROPOSAL, alternative: true, sources: [] },
            ],
          },
        ]}
      />,
    )
    const values = screen.getAllByRole('heading', { level: 4 })

    expect(values.map((value) => value.textContent)).toEqual([
      'LM337T · shown, from Research',
      'LM317T · from Examine, and Research’s alternative',
    ])
  })
})
