import { afterEach, describe, expect, it } from 'vitest'
import { hidePageBehind } from './page-behind-modal'

/** Adds a top-level element to the page. */
function add(id: string, attributes: Record<string, string> = {}) {
  const element = document.createElement('div')
  element.id = id
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value)
  }
  document.body.append(element)

  return element
}

/** The top-level elements no one can reach. */
const hidden = () =>
  [...document.body.children]
    .filter((each) => each.hasAttribute('inert') && each.getAttribute('aria-hidden') === 'true')
    .map((each) => each.id)

describe('hidePageBehind', () => {
  afterEach(() => document.body.replaceChildren())

  it('hides everything but the modal and its backdrop, until it closes', () => {
    for (const id of ['page', 'live', 'backdrop']) {
      add(id)
    }
    const show = hidePageBehind(add('modal'))

    expect(hidden()).toEqual(['page', 'live'])
    show()
    expect(hidden()).toEqual([])
    expect(document.querySelector('[inert], [aria-hidden]')).toBeNull()
  })

  it('keeps the page hidden until the last of several closes, in any order', () => {
    add('page')
    add('backdrop one')
    const first = hidePageBehind(add('one'))
    add('backdrop two')
    const second = hidePageBehind(add('two'))

    expect(hidden()).toEqual(['page', 'backdrop one', 'one'])
    first()
    expect(hidden()).toEqual(['page', 'backdrop one', 'one'])
    second()
    expect(hidden()).toEqual([])
  })

  it('closes one modal once, however often it is told to', () => {
    add('page')
    add('backdrop one')
    const first = hidePageBehind(add('one'))
    add('backdrop two')
    const second = hidePageBehind(add('two'))

    second()
    second()
    expect(hidden()).toEqual(['page', 'backdrop two', 'two'])
    first()
  })

  it('shows a modal again that another opened over', () => {
    add('page')
    add('backdrop one')
    const first = hidePageBehind(add('one'))
    add('backdrop two')
    const second = hidePageBehind(add('two'))

    second()
    expect(hidden()).toEqual(['page', 'backdrop two', 'two'])
    first()
  })

  it('leaves what the page had already hidden as it was', () => {
    const page = add('page', { inert: '', 'aria-hidden': 'true' })
    add('backdrop')
    const show = hidePageBehind(add('modal', { 'aria-hidden': 'true' }))

    expect(document.getElementById('modal')?.hasAttribute('aria-hidden')).toBe(false)
    show()
    expect(page.hasAttribute('inert')).toBe(true)
    expect(page.getAttribute('aria-hidden')).toBe('true')
  })
})
