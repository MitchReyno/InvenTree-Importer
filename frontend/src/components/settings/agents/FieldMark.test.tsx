import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { AgentsPageContext } from '#/context'
import type { AgentsPage } from './useAgentsPage'
import { changeMark, FieldMark } from './FieldMark'

test('a mark standing for two changed fields is found by either of them', () => {
  const page = {
    changes: [
      { key: 'providers.claude.default_model', label: 'Claude default model' },
      { key: 'providers.claude.default_effort', label: 'Claude default effort' },
    ],
    both: ['providers.claude.default_effort'],
  } as unknown as AgentsPage
  render(
    <AgentsPageContext.Provider value={page}>
      <FieldMark keys={['providers.claude.default_model', 'providers.claude.default_effort']} />
    </AgentsPageContext.Provider>,
  )

  const mark = screen.getByText('Changed in both places').parentElement
  expect(changeMark('providers.claude.default_effort')).toBe(mark)
  expect(changeMark('providers.claude.default_model')).toBe(mark)
  expect(changeMark('session_concurrency')).toBeNull()
})
