import { useState } from 'react'

/**
 * What a form was last drawn with: `view`, or the last one given once it is null. Each field of a
 * view must be the same value until what it holds changes, never one made on each render.
 */
export function useLastView<View extends object>(view: View | null): View | null {
  const [last, setLast] = useState(view)
  if (view && !(last && sameFields(last, view))) {
    setLast(view)
  }
  return view ?? last
}

function sameFields<View extends object>(one: View, other: View) {
  const keys = Object.keys(other) as (keyof View)[]
  return (
    keys.length === Object.keys(one).length && keys.every((key) => Object.is(one[key], other[key]))
  )
}
