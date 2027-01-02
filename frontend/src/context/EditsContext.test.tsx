import { renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { createEdits } from '#/edits/edits'
import { EditsContext, useEdits } from './EditsContext'

test('gives the open batch’s edits, and refuses to work outside one', () => {
  const edits = createEdits()
  const inside = renderHook(useEdits, {
    wrapper: ({ children }) => (
      <EditsContext.Provider value={edits}>{children}</EditsContext.Provider>
    ),
  })
  expect(inside.result.current).toBe(edits)
  expect(() => renderHook(useEdits)).toThrow('useEdits needs an EditsContext')
})
