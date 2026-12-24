import type { ReactNode } from 'react'
import { act, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { EvidenceDragContext, type EvidenceMoveOutcome } from './EvidenceDragContext'

type Handlers = {
  onBeforeDragStart: (event: { preventDefault: () => void }) => void
  onDragStart: () => void
  onDragEnd: (event: object) => void
}

// jsdom has no layout for a drag to cross, so the provider's own events are sent instead.
const drag = vi.hoisted(() => ({ handlers: null as unknown }))
vi.mock('@dnd-kit/react', async (original) => ({
  ...(await original<typeof import('@dnd-kit/react')>()),
  DragDropProvider: ({ children, ...handlers }: { children: ReactNode }) => {
    drag.handlers = handlers
    return children
  },
}))

const handlers = () => drag.handlers as Handlers

type Props = Parameters<typeof EvidenceDragContext>[0]

function show(onMove: Props['onMove'] = async () => 'saved', disabled = false) {
  const move = vi.fn(onMove)
  const onDraggingChange = vi.fn()
  render(
    <EvidenceDragContext disabled={disabled} onMove={move} onDraggingChange={onDraggingChange}>
      <p>Files</p>
    </EvidenceDragContext>,
  )

  return { move, onDraggingChange }
}

const drop = (source: string | undefined, target: string | undefined, canceled = false) =>
  act(async () =>
    handlers().onDragEnd({
      canceled,
      operation: {
        source: source === undefined ? null : { id: source },
        target: target === undefined ? null : { id: target },
      },
    }),
  )

function startPrevented() {
  const preventDefault = vi.fn()
  handlers().onBeforeDragStart({ preventDefault })
  return preventDefault.mock.calls.length === 1
}

const status = () => screen.getByRole('status')

test('a file dropped on a group is moved there, and the page told when it ends', async () => {
  const { move, onDraggingChange } = show()
  act(() => handlers().onDragStart())
  expect(status()).toHaveTextContent('Moving evidence.')
  expect(onDraggingChange).toHaveBeenLastCalledWith(true)
  await drop('evidence:a', 'group:g1')
  expect(move.mock.calls).toEqual([['a', 'g1']])
  expect(status()).toHaveTextContent('Evidence membership saved.')
  expect(onDraggingChange).toHaveBeenLastCalledWith(false)
})

test('dropping on the ungrouped files takes it out of its group', async () => {
  const { move } = show()
  await drop('evidence:a', 'group:ungrouped')
  expect(move.mock.calls).toEqual([['a', null]])
})

test.each<[string, Props['onMove'], string]>([
  ['its own group', async () => 'unchanged', 'Already in that group. Nothing was moved.'],
  ['a group, unconfirmed', async () => 'unconfirmed', 'Move not confirmed.'],
  [
    'a group, with the reply lost',
    async () => {
      throw new Error('lost')
    },
    'Move not confirmed.',
  ],
])('a drop on %s says so', async (_case, onMove, words) => {
  const { onDraggingChange } = show(onMove)
  await drop('evidence:a', 'group:g1')
  expect(status()).toHaveTextContent(words)
  expect(onDraggingChange).toHaveBeenLastCalledWith(false)
})

test.each([
  ['cancelled', ['evidence:a', 'group:g1', true], 'Move cancelled. Nothing was moved.'],
  ['dropped nowhere', ['evidence:a', undefined], 'No destination chosen. Nothing was moved.'],
  ['dropped on another file', ['evidence:a', 'evidence:b'], 'No destination chosen.'],
  ['of something else', ['group:g2', 'group:g1'], 'No destination chosen.'],
] as const)('a drag %s moves nothing', async (_case, [source, target, canceled], words) => {
  const { move, onDraggingChange } = show()
  await drop(source, target, canceled)
  expect(move).not.toHaveBeenCalled()
  expect(status()).toHaveTextContent(words)
  expect(onDraggingChange).toHaveBeenLastCalledWith(false)
})

test('no other drag starts while a move is being saved', async () => {
  const saving = deferred<EvidenceMoveOutcome>()
  show(() => saving.promise)
  expect(startPrevented()).toBe(false)
  await drop('evidence:a', 'group:g1')
  expect(status()).toHaveTextContent('Saving evidence membership…')
  expect(startPrevented()).toBe(true)

  await act(async () => saving.resolve('saved'))
  expect(startPrevented()).toBe(false)
})

test('nor while evidence can’t be edited', () => {
  show(undefined, true)
  expect(startPrevented()).toBe(true)
})

describe('what a screen reader hears', () => {
  type Announcements = Record<'dragstart' | 'dragover' | 'dragend', (event: object) => string>

  function announcements() {
    show()
    const { plugins } = drag.handlers as unknown as {
      plugins: { options?: { announcements?: Announcements } }[]
    }
    return plugins.find((plugin) => plugin.options?.announcements)!.options!.announcements!
  }

  const named = (label?: string) => ({ data: { label } })

  test('the file and the group under it are named', () => {
    const { dragstart, dragover } = announcements()
    expect(dragstart({ operation: { source: named('a.jpg') } })).toBe('Moving a.jpg.')
    expect(dragstart({ operation: { source: named() } })).toBe('Moving Evidence.')
    expect(dragover({ operation: { target: named('Paperwork') } })).toBe('Destination: Paperwork.')
    expect(dragover({ operation: { target: null } })).toBe('No destination selected.')
  })

  test('a drop doesn’t claim the move is saved', () => {
    const { dragend } = announcements()
    expect(dragend({ canceled: true })).toBe('Move cancelled.')
    expect(dragend({ canceled: false })).toMatch(/^Drag ended\. .* reported separately\.$/)
  })
})
