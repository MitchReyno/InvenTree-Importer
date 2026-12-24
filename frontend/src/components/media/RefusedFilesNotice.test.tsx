import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { RefusedFilesNotice } from './RefusedFilesNotice'

test('refused files are announced with the reason, until dismissed', async () => {
  const onDismiss = vi.fn()
  render(<RefusedFilesNotice reason="Files can be up to 20 MiB." onDismiss={onDismiss} />)

  expect(screen.getByRole('status')).toHaveTextContent(
    'Files not added. Files can be up to 20 MiB.',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
})
