import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { AgentsPageContext } from '#/context'
import type { AgentsPage } from './useAgentsPage'
import { FieldMark } from './FieldMark'

function mark(changed: string[]) {
  const page = {
    changes: changed.map((key) => ({ key, label: key })),
  } as unknown as AgentsPage

  return render(
    <AgentsPageContext.Provider value={page}>
      <FieldMark keys={['providers.claude.default_model', 'providers.claude.default_effort']} />
    </AgentsPageContext.Provider>,
  )
}

test('one mark stands for two fields when either is changed', () => {
  mark(['providers.claude.default_effort'])

  expect(screen.getAllByRole('img', { name: 'Changed, not saved' })).toHaveLength(1)
})

test('a field as saved carries no mark', () => {
  mark(['session_concurrency'])

  expect(screen.queryByRole('img', { name: 'Changed, not saved' })).not.toBeInTheDocument()
})
