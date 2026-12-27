import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { AgentSubsection, scrollToSubsection } from './AgentSubsection'

test('a subsection is named by its heading, which a link moves to', () => {
  render(
    <AgentSubsection id="tags" lead="For new batches" status="Saved">
      <p>The form</p>
    </AgentSubsection>,
  )
  const section = screen.getByRole('region', { name: 'Tag suggestions' })
  expect(section).toHaveTextContent('Tag suggestionsSavedFor new batchesThe form')

  const heading = screen.getByRole('heading', { name: 'Tag suggestions' })
  heading.scrollIntoView = vi.fn()
  scrollToSubsection('tags')
  expect(heading).toHaveFocus()
  expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
})

test('moving to one that isn’t shown does nothing', () => {
  render(<button autoFocus>Here</button>)
  scrollToSubsection('research')
  expect(screen.getByRole('button')).toHaveFocus()
})
