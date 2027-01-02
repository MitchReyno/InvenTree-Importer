import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { BatchCommandsProvider, EditsContext } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { createEditServer } from '#/test/edit-server'
import { partA, readBatch } from '#/test/records-stage'
import { createEdits } from './edits'
import { partName } from './part-text'
import { useSavedValue } from './useSavedValue'

const name = partName(partA)
const ORIGINAL = name.read(readBatch)!

function draw(answer: CaptureSnapshotDto | false | null = null) {
  const edits = createEdits()
  edits.read(readBatch)
  const server = createEditServer(partA, readBatch)
  const report = vi.fn()
  const editOrUnknown = vi.fn(async () => answer)

  const wrapper = ({ children }: { children: ReactNode }) => (
    <BatchCommandsProvider value={batchCommands({ editOrUnknown })}>
      <EditsContext.Provider value={edits}>{children}</EditsContext.Provider>
    </BatchCommandsProvider>
  )

  const show = () =>
    renderHook(({ disabled }) => useSavedValue(name, ORIGINAL, { disabled, of: 'Film', report }), {
      wrapper,
      initialProps: { disabled: false },
    })

  const theirs = (value: string) => {
    server.other(name as never, value)
    edits.read(server.read())
  }

  return { edits, report, show, theirs, editOrUnknown }
}

test('an edit another tab’s save ends before it is drawn is not left counted as unsaved', () => {
  const { report, show, theirs } = draw()
  const { result } = show()
  act(() => {
    result.current.type('Theirs')
    theirs('Theirs')
  })
  expect(report).toHaveBeenLastCalledWith(false)
  act(() => result.current.leave())
  act(() => theirs('Later'))
  expect(result.current.text).toBe('Later')
})

test('an edit starts from the saved value on screen, which the page’s batch can be behind', () => {
  const { show, theirs } = draw()
  const { result } = show()
  act(() => theirs('Theirs'))
  expect(result.current.text).toBe('Theirs')
  act(() => result.current.type('Theirs!'))
  expect(result.current).toMatchObject({ standing: 'edited', canSave: true })
})

test('a value that changed before it was drawn is asked about', () => {
  const { show, theirs } = draw()
  const { result } = show()
  act(() => {
    theirs('Theirs')
    result.current.type('Mine')
  })
  expect(result.current).toMatchObject({ standing: 'clash', saved: 'Theirs' })
})

test('the change is named, and the page can drop it', () => {
  const { report, show } = draw()
  const { result } = show()
  act(() => result.current.type('Mine'))
  const [change] = report.mock.lastCall![1]
  expect(change.label).toBe('Film · name')
  act(() => {
    change.discard()
  })
  expect(result.current).toMatchObject({ text: ORIGINAL, standing: 'resting' })
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a form drawn again shows the edit, and counts it again', () => {
  const { report, show } = draw()
  const first = show()
  act(() => first.result.current.type('Mine '))
  first.unmount()
  expect(report).toHaveBeenLastCalledWith(false)
  const { result } = show()
  expect(result.current).toMatchObject({ text: 'Mine', standing: 'edited' })
  expect(report).toHaveBeenLastCalledWith(true, [expect.objectContaining({ label: 'Film · name' })])
})

test('a field that is turned off shows its value as it is saved', () => {
  const { show } = draw()
  const { result, rerender } = show()
  act(() => result.current.type(' Mine '))
  expect(result.current.text).toBe(' Mine ')
  rerender({ disabled: true })
  expect(result.current.text).toBe('Mine')
})

test('a value that changes under a space just typed is asked about, and counts as unsaved', () => {
  const { report, show, theirs } = draw()
  const { result } = show()
  act(() => result.current.type(`${ORIGINAL} `))
  expect(result.current.standing).toBe('resting')
  expect(report).not.toHaveBeenCalledWith(true, expect.anything())
  act(() => theirs('Theirs'))
  expect(result.current).toMatchObject({ text: `${ORIGINAL} `, standing: 'clash' })
  expect(report).toHaveBeenLastCalledWith(true, [expect.objectContaining({ label: 'Film · name' })])
  act(() => result.current.takeSaved())
  expect(result.current).toMatchObject({ text: 'Theirs', standing: 'resting' })
})

test('a save that saved nothing says so until the next one', async () => {
  const { show, editOrUnknown } = draw(false)
  const { result } = show()
  act(() => result.current.type('Mine'))
  await act(() => result.current.save())
  expect(result.current).toMatchObject({ refused: true, canSave: true })
  editOrUnknown.mockResolvedValue(null)
  await act(() => result.current.save())
  expect(result.current).toMatchObject({ refused: false, sending: 'unknown' })
})
