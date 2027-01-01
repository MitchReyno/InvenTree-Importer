import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { AgentLine } from './AgentLine'

it('names the step and its latest line, and opens that step in Processing', () => {
  render(
    <AgentLine
      batchId="b"
      status={{ step: 'research', text: 'Checking the datasheet', state: 'waiting_input' }}
    />,
  )
  const line = screen.getByText('Research · Checking the datasheet').closest('p')
  expect(line).toHaveTextContent('Waiting for you')
  expect(screen.getByRole('link', { name: 'Open in Processing' })).toHaveAttribute(
    'href',
    '#b/processing/research',
  )
})

it('shows nothing for a lot no session works on', () => {
  const { container } = render(<AgentLine batchId="b" status={null} />)
  expect(container).toBeEmptyDOMElement()
})

it('marks the line updating while its read predates the last status hint', () => {
  render(
    <AgentLine
      batchId="b"
      status={{ step: 'research', text: 'Checking the datasheet', state: 'running' }}
      current={false}
    />,
  )
  const text = screen.getByText(/Checking the datasheet/)
  expect(text).toHaveTextContent('Research · Checking the datasheet · Updating…')
  expect(text).toHaveAttribute('aria-busy', 'true')
})
