import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialogOpener, trackDialogOpeners } from './dialog-opener'

describe('dialogOpener', () => {
  let stop: () => void
  beforeEach(() => {
    vi.useFakeTimers()
    stop = trackDialogOpeners()
  })
  afterEach(() => {
    vi.runAllTimers()
    stop()
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  const add = (html: string) => {
    document.body.insertAdjacentHTML('beforeend', html)

    return document.body.lastElementChild as HTMLElement
  }

  it('is the control just clicked, though something else has focus', () => {
    const focused = add('<input />')
    const button = add('<button><span>Open</span></button>')
    focused.focus()

    button.querySelector('span')!.click()
    expect(dialogOpener()).toBe(button)
    vi.runAllTimers()
    expect(dialogOpener()).toBe(focused)
  })

  it('is what has focus when the click was on no control, or in a menu', () => {
    const focused = add('<input />')
    const text = add('<p>Text</p>')
    const menu = add('<div role="menu"><button role="menuitem">Open</button></div>')
    focused.focus()

    text.click()
    expect(dialogOpener()).toBe(focused)
    menu.querySelector('button')!.click()
    expect(dialogOpener()).toBe(focused)
  })

  it('is not a control the click removed, nor one clicked once tracking stops', () => {
    const focused = add('<input />')
    const removed = add('<button>Open</button>')
    const button = add('<button>Open</button>')
    focused.focus()

    removed.click()
    removed.remove()
    expect(dialogOpener()).toBe(focused)
    stop()
    button.click()
    expect(dialogOpener()).toBe(focused)
  })
})
