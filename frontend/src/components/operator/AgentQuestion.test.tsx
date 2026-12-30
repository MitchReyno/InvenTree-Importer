import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { OpenQuestion } from '#/operator/review-model'
import type { ProcessingClient } from '#/processing/types'
import { render } from '#/test/render'
import { AgentQuestion } from './AgentQuestion'

const asked = (blocks: boolean) =>
  ({
    id: 'q1',
    step: 'images',
    captureRevision: '1',
    question: {
      id: 'q1',
      schema_version: 'bench-intake-question/2',
      state: 'open',
      steps: [
        {
          id: 'which',
          prompt: 'Which photo shows this lot?',
          assumption: 'The second one.',
          answer: { kind: 'text' },
        },
      ],
      ...(blocks ? { blocks_approval: true } : {}),
    },
  }) as unknown as OpenQuestion

describe('AgentQuestion', () => {
  it('says which agent’s question holds the approval, and offers both ways to answer', async () => {
    const onAnswer = vi.fn()
    render(<AgentQuestion batchId="batch" question={asked(true)} onAnswer={onAnswer} />)
    expect(screen.getByText('Holds approval')).toBeVisible()
    expect(screen.getByText('Which photo shows this lot?')).toBeVisible()
    expect(
      screen.getByText('This lot can’t be approved until you answer the Images agent’s question.'),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Answer the open question' })).toHaveAttribute(
      'href',
      '#batch/processing/images/q1',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Answer here' }))
    expect(onAnswer).toHaveBeenCalledOnce()
  })

  it('asks for another answer to be sent first only while there is one to lose', () => {
    const at = (onAnswer?: () => void) => (
      <AgentQuestion batchId="batch" question={asked(true)} answeringAnother onAnswer={onAnswer} />
    )

    const view = render(at())
    expect(screen.getByText(/Send or discard your answer below first/)).toBeVisible()
    view.rerender(at(() => {}))
    expect(screen.queryByText(/Send or discard/)).toBeNull()
    expect(screen.getByText(/until you answer the Images agent’s question/)).toBeVisible()
  })

  it('holds nothing for a question asked on an assumption', () => {
    render(<AgentQuestion batchId="batch" question={asked(false)} />)
    expect(screen.getByText('Processing has an open question about this lot.')).toBeVisible()
    expect(screen.queryByText('Holds approval')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([
    ['the read fails', async (fail: () => void) => fail()],
    ['the operator has started on something else', () => userEvent.keyboard('{Tab}')],
  ])('gives up a link’s focus once %s', async (_when, happen) => {
    const onFocused = vi.fn()

    const at = (waitReason: string) => (
      <AgentQuestion
        batchId="batch"
        question={null}
        waitReason={waitReason}
        focus
        onFocused={onFocused}
      />
    )

    const view = render(at('Updating…'))
    expect(onFocused).not.toHaveBeenCalled()
    await happen(() => view.rerender(at('Status unavailable')))
    expect(onFocused).toHaveBeenCalledOnce()
    expect(document.body).toHaveFocus()
  })

  it('waits for the read before giving up on a question a link asked for', () => {
    const onFocused = vi.fn()

    const at = (question: OpenQuestion | null, waitReason?: string) => (
      <AgentQuestion
        batchId="batch"
        question={question}
        waitReason={waitReason}
        focus
        onFocused={onFocused}
      />
    )

    const view = render(at(null, 'Updating…'))
    expect(onFocused).not.toHaveBeenCalled()
    view.rerender(at(null))
    expect(onFocused).toHaveBeenCalledOnce()
    expect(document.body).toHaveFocus()
  })

  describe('on a lot whose identity can change', () => {
    const under = (revision: string) => {
      const open = asked(true)
      const question = { ...open.question, subject_id: 'lot', identity_revision: revision }
      return { ...open, question }
    }

    const matchClient = () => {
      const lots = [{ lot_id: 'lot', identity_revision: '4' }]
      return { match: vi.fn(async () => ({ lots })) } as unknown as ProcessingClient
    }

    const mark = 'It was asked before the lot’s identity changed. You can still answer it.'

    it('marks a question asked under an earlier identity, which still holds approval', async () => {
      render(<AgentQuestion batchId="batch" question={under('3')} onAnswer={() => {}} />, {
        clients: { processing: matchClient() },
      })
      expect(await screen.findByText(mark)).toBeVisible()
      expect(screen.getByText('Holds approval')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Answer here' })).toBeEnabled()
    })

    it('marks none asked under the identity it has now', async () => {
      const processing = matchClient()
      render(<AgentQuestion batchId="batch" question={under('4')} />, { clients: { processing } })
      await waitFor(() => expect(processing.match).toHaveResolved())
      expect(screen.queryByText(mark)).toBeNull()
    })
  })
})
