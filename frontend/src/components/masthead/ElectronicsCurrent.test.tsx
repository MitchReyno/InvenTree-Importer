import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mastheadMotionController } from '#/theme/masthead-motion'
import { ElectronicsCurrent } from './ElectronicsCurrent'

const scene = vi.hoisted(() => ({ create: vi.fn() }))
// The real scene draws through WebGL, which jsdom doesn't have.
vi.mock('#/electronics-current/scene', () => ({ createElectronicsCurrent: scene.create }))

function drawing() {
  const controller = {
    setPointer: vi.fn(),
    clearPointer: vi.fn(),
    setReducedMotion: vi.fn(),
    setTheme: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    dispose: vi.fn(),
  }
  scene.create.mockReturnValue(controller)

  return controller
}

beforeEach(() => {
  scene.create.mockReset()
  vi.stubGlobal('WebGL2RenderingContext', class {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.theme
  act(() => mastheadMotionController().choose('on'))
})

async function show(layout?: 'band' | 'field') {
  const controller = drawing()
  const view = render(<ElectronicsCurrent layout={layout} />)
  await waitFor(() => expect(scene.create).toHaveBeenCalledOnce())

  return { controller, unmount: view.unmount }
}

test('without WebGL 2 the canvas stays empty', async () => {
  vi.stubGlobal('WebGL2RenderingContext', undefined)
  drawing()
  render(<ElectronicsCurrent />)
  await vi.dynamicImportSettled()
  expect(screen.getByTestId('electronics-current')).toHaveAttribute('aria-hidden', 'true')
  expect(scene.create).not.toHaveBeenCalled()
})

test('it draws in the page’s theme and layout, and follows the theme', async () => {
  document.documentElement.dataset.theme = 'dark'
  const { controller } = await show('field')
  expect(scene.create).toHaveBeenCalledWith(
    screen.getByTestId('electronics-current'),
    expect.objectContaining({ theme: 'dark', layout: 'field', paused: false }),
  )
  document.documentElement.dataset.theme = 'light'
  await waitFor(() => expect(controller.setTheme).toHaveBeenLastCalledWith('light'))
})

test('the device’s switch pauses the same drawing, and starts it again', async () => {
  const { controller } = await show()
  act(() => mastheadMotionController().choose('off'))
  expect(controller.pause).toHaveBeenCalledOnce()
  act(() => mastheadMotionController().choose('on'))
  expect(controller.resume).toHaveBeenCalledOnce()
  expect(scene.create).toHaveBeenCalledOnce()
})

test('it follows the pointer until that leaves or the page scrolls', async () => {
  const { controller } = await show()
  fireEvent.pointerMove(window, { clientX: 12, clientY: 34 })
  expect(controller.setPointer.mock.calls).toEqual([[12, 34]])
  fireEvent.scroll(window)
  fireEvent.pointerCancel(window)
  fireEvent.pointerLeave(document.documentElement)
  expect(controller.clearPointer).toHaveBeenCalledTimes(3)
})

test('leaving the page ends the drawing and everything it listened to', async () => {
  const { controller, unmount } = await show()
  unmount()
  expect(controller.dispose).toHaveBeenCalledOnce()
  fireEvent.pointerMove(window)
  fireEvent.scroll(window)
  expect(controller.setPointer).not.toHaveBeenCalled()
  expect(controller.clearPointer).not.toHaveBeenCalled()
})

test('a page left before the drawing loads never starts one', async () => {
  drawing()
  render(<ElectronicsCurrent />).unmount()
  await vi.dynamicImportSettled()
  expect(scene.create).not.toHaveBeenCalled()
})
