import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useLastShown } from './useLastShown'

type Row = { id: string; text: string }

const rowsOf = ({ rows }: { rows: Row[] }) => rows

const keyOf = ({ id }: Row) => id

const read = (...ids: string[]) => ({ rows: ids.map((id) => ({ id, text: `${id}1` })) })

it('keeps a row a later read left out, as it was last given, until it comes back', () => {
  const { result, rerender } = renderHook(({ source }) => useLastShown(source, rowsOf, keyOf), {
    initialProps: { source: read('a', 'b') },
  })

  const shown = () => result.current.map(({ row, current }) => `${row.text}:${current}`)

  expect(shown()).toEqual(['a1:true', 'b1:true'])
  rerender({ source: read('b') })
  expect(shown()).toEqual(['b1:true', 'a1:false'])
  rerender({ source: read() })
  expect(shown()).toEqual(['b1:false', 'a1:false'])
  rerender({ source: { rows: [{ id: 'a', text: 'a2' }] } })
  expect(shown()).toEqual(['a2:true', 'b1:false'])
})
