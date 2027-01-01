import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import { picker } from '#/test/picker'
import { SearchablePicker } from './SearchablePicker'

type Shelf = { id: string }

const kept = new Map<string, Shelf>()

/** Shelves as new objects, or as the same ones each time. */
function shelves(ids: readonly string[], rebuilt: boolean) {
  return ids.map((id) => {
    const shelf = (!rebuilt && kept.get(id)) || { id }
    kept.set(id, shelf)
    return shelf
  })
}

const answer = fc.record({
  ids: fc.shuffledSubarray(['a', 'b', 'c', 'd', 'e']),
  rebuilt: fc.boolean(),
  /** The row that ends up under a pointer at rest, when there is one. */
  under: fc.option(fc.nat(59)),
})
const key = fc.constantFrom('ArrowDown' as const, 'ArrowUp' as const)
const step = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('key' as const), key }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('answer' as const), answer }) },
  // An answer React handles together with a key, in either order.
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('both' as const),
      key,
      answer,
      keyFirst: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('hover' as const), at: fc.nat(59) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constantFrom('type' as const, 'enter' as const) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('escape' as const) }) },
)

test('the highlight is where the operator put it, or else first, and Enter picks only that', async () => {
  await check(
    'frontend/picker-highlight',
    'steps',
    [fc.array(step, { minLength: 4, maxLength: 30 })],
    async (steps) => {
      let list = ['a', 'b', 'c']
      let open = false
      let place: string | null = null
      let typed = ''
      let picked: string[] = []

      let setList: (next: Shelf[]) => void = () => {}

      function Picker() {
        const [options, setOptions] = useState(() => shelves(list, true))
        const [input, setInput] = useState('')
        setList = setOptions
        return (
          <SearchablePicker<Shelf>
            label="Shelf"
            options={options}
            value={null}
            inputValue={input}
            onInputChange={setInput}
            onChange={({ id }) => picked.push(id)}
            getOptionLabel={({ id }) => id}
            getOptionValue={({ id }) => id}
            noOptionsMessage={() => 'No shelves'}
            placeholder="Choose"
          />
        )
      }

      const expected = () => {
        if (!open) {
          return null
        }
        return place === null ? (list[0] ?? null) : list.includes(place) ? place : null
      }

      const shown = () => {
        const id = picker('Shelf').getAttribute('aria-activedescendant')
        return id ? document.getElementById(id)!.textContent : null
      }

      function modelKey(name: 'ArrowDown' | 'ArrowUp') {
        if (!open) {
          open = true
          place = name === 'ArrowUp' ? (list.at(-1) ?? null) : null
          return
        }
        const at = list.indexOf(expected() ?? '')
        const next =
          name === 'ArrowDown' ? (at + 1) % list.length : at > 0 ? at - 1 : list.length - 1
        place = list[next] ?? place
      }

      /** What a browser sends when a new list puts another row under a pointer at rest. */
      function passUnder(at: number | null) {
        const rows = screen.queryAllByRole('option')
        if (at !== null && rows.length) {
          fireEvent.mouseOver(rows[at % rows.length]!)
        }
      }

      render(<Picker />)
      try {
        for (const event of steps) {
          const press = (name: string) => fireEvent.keyDown(picker('Shelf'), { key: name })

          const before = expected()
          switch (event.do) {
            case 'key':
              press(event.key)
              modelKey(event.key)
              break
            case 'answer':
              await act(async () => setList(shelves(event.answer.ids, event.answer.rebuilt)))
              list = event.answer.ids
              passUnder(event.answer.under)
              break
            case 'both': {
              const answered = () => setList(shelves(event.answer.ids, event.answer.rebuilt))

              // Either way the key acts on the list still on screen.
              modelKey(event.key)
              list = event.answer.ids
              await act(async () => {
                if (!event.keyFirst) {
                  answered()
                }
                press(event.key)
                if (event.keyFirst) {
                  answered()
                }
              })
              passUnder(event.answer.under)
              break
            }
            case 'hover': {
              if (open && list.length) {
                const at = event.at % list.length
                const option = screen.getAllByRole('option')[at]!
                // The first move only tells react-select the pointer is in use again.
                fireEvent.mouseMove(option)
                fireEvent.mouseMove(option)
                place = list[at]!
              }
              break
            }
            case 'type':
              typed += 'x'
              fireEvent.change(picker('Shelf'), { target: { value: typed } })
              open = true
              place = null
              break
            case 'enter':
              press('Enter')
              expect(picked).toEqual(before === null ? [] : [before])
              if (before !== null) {
                picked = []
                open = false
                place = null
                typed = ''
              }
              break
            case 'escape':
              press('Escape')
              if (open) {
                open = false
                place = null
                typed = ''
              }
              break
          }
          expect(shown()).toBe(expected())
        }
      } finally {
        cleanup()
      }
    },
  )
})
