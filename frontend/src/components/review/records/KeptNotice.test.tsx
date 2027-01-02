import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { KeptNotice } from './KeptNotice'

it('says what changed and that the work can’t be saved, and drops it on request', async () => {
  const onDiscard = vi.fn()
  render(<KeptNotice why="This lot was retired." onDiscard={onDiscard} />)
  expect(screen.getByRole('alert')).toHaveTextContent(
    /This lot was retired\. Your unsaved change is kept here, but it can’t be saved\./,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Discard this change' }))
  expect(onDiscard).toHaveBeenCalledOnce()
})
