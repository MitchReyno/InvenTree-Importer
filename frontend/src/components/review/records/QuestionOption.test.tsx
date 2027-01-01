import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { QuestionOption } from './QuestionOption'

describe('QuestionOption', () => {
  it('shows the evidence behind a value beside it, and describes the button by it', async () => {
    const choose = vi.fn()
    const option = { label: 'Keep LM317T', detail: 'Low, 2 sources. The suffix is worn.' }
    render(<QuestionOption option={option} disabled={false} onChoose={choose} />)
    const button = screen.getByRole('button', { name: 'Keep LM317T' })
    expect(button).toHaveAccessibleDescription('Low, 2 sources. The suffix is worn.')
    await userEvent.click(button)
    expect(choose).toHaveBeenCalledOnce()
  })

  it('describes nothing when a value has no evidence to show', () => {
    render(<QuestionOption option={{ label: '50' }} disabled onChoose={vi.fn()} />)
    const button = screen.getByRole('button', { name: '50' })
    expect(button).toBeDisabled()
    expect(button).not.toHaveAttribute('aria-describedby')
  })
})
