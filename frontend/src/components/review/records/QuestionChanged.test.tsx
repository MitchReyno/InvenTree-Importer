import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { QuestionChanged, QuestionEnded } from './QuestionChanged'

describe('QuestionChanged', () => {
  it('announces the change and reports the operator’s check', async () => {
    const onCheck = vi.fn()
    render(<QuestionChanged disabled={false} onCheck={onCheck} />)
    expect(screen.getByRole('status')).toHaveTextContent(/changed after you began answering/)
    await userEvent.click(screen.getByRole('button', { name: 'I’ve checked my answer' }))
    expect(onCheck).toHaveBeenCalledOnce()
  })

  it('cannot be checked while the record is read-only', () => {
    render(<QuestionChanged disabled onCheck={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'I’ve checked my answer' })).toBeDisabled()
  })
})

describe('QuestionEnded', () => {
  it('says the answer can’t be sent, and discards it only when asked', async () => {
    const onDiscard = vi.fn()
    render(<QuestionEnded disabled={false} onDiscard={onDiscard} />)
    expect(screen.getByRole('status')).toHaveTextContent(/can’t be sent/)
    expect(onDiscard).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Discard my answer' }))
    expect(onDiscard).toHaveBeenCalledOnce()
  })
})
