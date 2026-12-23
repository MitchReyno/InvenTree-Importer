import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { FieldQuestionDto } from '@invimport/contracts'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { figure } from '#/test/question-figures'
import { render } from '#/test/render'
import { FieldQuestionFigures } from './FieldQuestionFigures'

const question = {
  lot_id: IDENTITY_IDS.lot,
  field: 'quantity',
  prompt: 'How many?',
  step: { id: 'quantity', prompt: 'How many?', assumption: '', answer: { kind: 'number' } },
  basis: 'a'.repeat(64),
} as FieldQuestionDto

describe('FieldQuestionFigures', () => {
  it('takes each picture from its own place in the record that gave it', () => {
    const proposal = 'd6e1a4f2-90b7-4c51-8f0e-3c5b7a9d1e22'
    // The second of three was removed, so the places are not the pictures' order here.
    const figures = [1, 3].map((index) => ({ ...figure(index), proposal_id: proposal, index }))
    render(
      <FieldQuestionFigures
        batch={identityBatch()}
        question={{ ...question, figures }}
        title="Quantity"
      />,
    )
    const pictures = screen.getByRole('group', { name: '2 pictures for this question' })
    const sources = [...pictures.querySelectorAll('img')].map((image) => image.getAttribute('src'))
    for (const index of [1, 3]) {
      expect(sources).toContainEqual(
        expect.stringContaining(`/proposals/${proposal}/figures/quantity/${index}/view`),
      )
    }
    expect(sources.some((source) => source?.includes('/quantity/2/'))).toBe(false)
  })

  it('shows nothing for a question without pictures', () => {
    const { container } = render(
      <FieldQuestionFigures batch={identityBatch()} question={question} title="Quantity" />,
    )
    expect(container.querySelector('img')).toBeNull()
  })
})
