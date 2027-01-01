import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { QuestionLine } from './QuestionLine'

const prompt = 'How many are in the bag?'

describe('QuestionLine', () => {
  it.each([
    ['question', 'Question'],
    ['holds_stages', 'Holds Research and Images'],
    ['holds_approval', 'Holds approval'],
  ] as const)(
    'names what a %s line waits for, with the whole prompt in its tooltip',
    (line, label) => {
      render(<QuestionLine line={line} field="Quantity" prompt={prompt} open={false} />)
      const shown = screen.getByRole('group', { name: `Quantity: ${label}` })
      expect(within(shown).getByText(label)).toBeVisible()
      expect(within(shown).getByText(prompt)).toHaveAttribute('title', prompt)
      // It can't be answered until its question is read.
      expect(within(shown).queryByRole('button')).toBeNull()
    },
  )

  it('opens from its Answer button, or from anywhere on it in a table', async () => {
    const onToggle = vi.fn()
    const line = { line: 'question', field: 'Quantity', prompt, onToggle } as const
    const { rerender } = render(<QuestionLine {...line} open={false} />)
    await userEvent.click(screen.getByRole('button', { name: 'Answer Quantity' }))
    rerender(<QuestionLine {...line} open={false} compact />)
    await userEvent.click(screen.getByText(prompt))
    expect(onToggle).toHaveBeenCalledTimes(2)
    rerender(<QuestionLine {...line} open compact controls="panel" />)
    const button = screen.getByRole('button', { name: `Answer Quantity. Question: ${prompt}` })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(button).toHaveAttribute('aria-controls', 'panel')
  })
})
