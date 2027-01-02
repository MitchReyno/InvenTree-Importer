import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

/** The batch header's menu button, which holds its rarely used actions. */
export const batchActions = { name: 'Batch actions' }

/** Archives the batch from its header's menu. */
export async function archiveBatch(user: UserEvent) {
  await user.click(await screen.findByRole('button', batchActions))
  await user.click(await screen.findByRole('menuitem', { name: 'Archive batch' }))
}
