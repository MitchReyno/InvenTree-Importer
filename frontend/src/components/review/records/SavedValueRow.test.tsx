import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ClosedFormContext, ReloadContext } from '#/context'
import { partName } from '#/edits/part-text'
import { useSavedValue } from '#/edits/useSavedValue'
import { drawLive } from '#/test/live-batch'
import { partA } from '#/test/records-stage'
import { SavedValueRow } from './SavedValueRow'

const name = partName(partA)

const report = vi.fn()

function Form({ valid = true, retry }: { valid?: boolean; retry?: () => Promise<void> }) {
  const held = useSavedValue(name, 'Carbon film resistor', { disabled: false, of: 'Part', report })
  return (
    <>
      <button onClick={() => held.change(() => 'Mine')}>Choose mine</button>
      <SavedValueRow
        held={held}
        label="Name"
        name="name"
        now={held.saved}
        save="Save name"
        disabled={false}
        valid={valid}
        problem={retry ? 'The removal was refused.' : ''}
        retry={retry}
      >
        <button>Another action</button>
      </SavedValueRow>
    </>
  )
}

const button = (label: string | RegExp) => screen.queryByRole('button', { name: label })

const choose = () => userEvent.click(button('Choose mine')!)

test('a clash is asked about, and names what is saved now', async () => {
  const { savedElsewhere } = drawLive(() => <Form />)
  await choose()
  savedElsewhere(name, 'Theirs')
  expect(
    screen.getByRole('group', { name: 'Name changed since you started editing' }),
  ).toHaveTextContent('now Theirs.')
  await userEvent.click(button('Keep mine')!)
  expect(button('Save name')).toBeEnabled()
})

test('a closed form asks nothing, as nothing in it can be saved', async () => {
  const { savedElsewhere } = drawLive(() => (
    <ClosedFormContext.Provider value={true}>
      <Form />
    </ClosedFormContext.Provider>
  ))
  await choose()
  savedElsewhere(name, 'Theirs')
  expect(screen.queryByRole('group')).toBeNull()
  expect(button('Save name')).toBeDisabled()
})

test('a value that can’t be saved as it is waits, beside the row’s other button', async () => {
  drawLive(() => <Form valid={false} />)
  await choose()
  expect(button('Save name')).toBeDisabled()
  expect(button('Another action')).toBeEnabled()
})

test('the retry is the other button’s own until this value’s save is refused', async () => {
  const [retry, reload] = [vi.fn(async () => {}), vi.fn(async () => true)]
  const { server } = drawLive(() => (
    <ReloadContext.Provider value={reload}>
      <Form retry={retry} />
    </ReloadContext.Provider>
  ))
  await userEvent.click(button(/^Load current values/)!)
  expect(retry).toHaveBeenCalledOnce()

  await choose()
  // What another client saved isn't read yet, so this save is refused.
  server.other(name as never, 'Theirs')
  await userEvent.click(button('Save name')!)
  expect(button('Save name')).toBeDisabled()
  await userEvent.click(button('Keep mine')!)
  await userEvent.click(button(/^Load current values/)!)
  expect(reload).not.toHaveBeenCalled()
  expect(retry).toHaveBeenCalledTimes(2)
})
