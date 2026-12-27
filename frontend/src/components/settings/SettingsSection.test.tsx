import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { SettingsSection } from './SettingsSection'

test.each([
  [true, 1],
  [undefined, 0],
])('a section is named by its heading, with the AI mark for agents: %s', (agent, marks) => {
  const { container } = render(
    <SettingsSection title="Agents" lead="Who does the work." agent={agent}>
      <p>Cards</p>
    </SettingsSection>,
  )

  const section = screen.getByRole('region', { name: 'Agents' })
  expect(section).toHaveTextContent('AgentsWho does the work.Cards')
  expect(container.querySelectorAll('[data-ai-mark]')).toHaveLength(marks)
})
