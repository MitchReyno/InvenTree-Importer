import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { sameShownRegion, shownRegion, type ShownRegionDto } from '@invimport/contracts'
import { check, fc } from '@invimport/test-kit/sequence'
import { regionPlace, useRegionChoice } from './useRegionChoice'

const LOTS = ['a', 'b', 'c']
const REGIONS = ['one', 'two', 'three', 'four']

interface Region {
  id: string
  lot: string
  root: string | null
  revision: number
  photoRemoved: boolean
}

/** The batch's regions as `evidence-observations.service.ts` in `intake-server/src/capture` keeps them. */
function captureServer() {
  let revision = 1
  const regions: Region[] = REGIONS.map((id) => ({
    id,
    lot: 'a',
    root: null,
    revision,
    photoRemoved: false,
  }))

  const get = (id: string) => regions.find((item) => item.id === id)!

  const groupOf = (id: string) => {
    const root = get(id).root ?? id
    return regions.filter((item) => item.id === root || item.root === root)
  }

  /** The region a group shows under: its first, or the oldest whose photo is there. */
  const headOf = (id: string) => {
    const group = groupOf(id).filter((item) => !item.photoRemoved)
    return group.find((item) => item.root === null) ?? group[0]
  }

  /** `hiddenWith`: the regions on removed photos that go where the group's head goes. */
  const hiddenWith = (id: string) =>
    headOf(id)?.id === id ? groupOf(id).filter((item) => item.photoRemoved) : []

  /** `readEvidenceObservations`: leaves out removed photos, and shows each group under its head. */
  const read = () =>
    regions
      .filter((item) => !item.photoRemoved)
      .map((item) => {
        const head = headOf(item.id).id
        return {
          id: item.id,
          status: 'active' as const,
          lot_id: item.lot,
          revision: `${item.revision}`,
          ...(head === item.id ? {} : { same_item_as: head }),
        }
      })

  return {
    get,
    groupOf,
    read,
    revision: () => revision,
    /** `requireShown`: refuses a region that isn't as the page showed it. */
    isAsShown(id: string, was: ShownRegionDto) {
      const now = shownRegion(read(), id)
      return now !== null && sameShownRegion(now, was)
    },
    /** `moveRegion`: takes the group's hidden regions along, then ends the marks between lots. */
    move(id: string, lot: string) {
      revision += 1
      const along = get(id).lot === lot ? [] : hiddenWith(id)
      for (const item of [get(id), ...along]) {
        Object.assign(item, { lot, revision })
      }
      for (const item of regions) {
        if (item.root && get(item.root).lot !== item.lot) {
          item.root = null
        }
      }
    },
    /** `markSameItem`: a head brings its group to the target's root; the target is edited too. */
    mark(id: string, sameAs: string) {
      // `same_item_self`: refused before anything is saved.
      if (id === sameAs) {
        return false
      }
      const root = get(sameAs).root ?? sameAs
      if (get(id).lot !== get(sameAs).lot) {
        return false
      }
      // `editBatch`: a mark that changes nothing is still a saved edit.
      revision += 1
      if (root === (get(id).root ?? id)) {
        return false
      }
      for (const item of headOf(id).id === id ? groupOf(id) : [get(id)]) {
        Object.assign(item, { root, revision })
      }
      get(sameAs).revision = revision
      return true
    },
  }
}

const which = fc.constantFrom(...REGIONS)
const lot = fc.constantFrom(...LOTS)
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('choose' as const), lot }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('read' as const) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('move' as const), id: which, lot }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('mark' as const), id: which, as: which }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('remove-photo' as const), id: which }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('restore-photo' as const), id: which }) },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('send' as const),
      answer: fc.constantFrom('saved' as const, 'lost' as const, 'refused' as const),
      readFirst: fc.boolean(),
    }),
  },
)

test('a move is only sent while nobody moved or marked its region since the choice', async () => {
  let refused = 0
  await check(
    'frontend/region-choice',
    'move',
    [fc.array(step, { minLength: 4, maxLength: 40 })],
    async (steps) => {
      const server = captureServer()
      let page = { at: server.revision(), regions: server.read() }
      const { result, rerender, unmount } = renderHook(
        ({ regions }) =>
          useRegionChoice(
            () => regionPlace(regions, 'one'),
            (value) => regions.some((item) => item.id === 'one' && item.lot_id === value),
          ),
        { initialProps: page },
      )

      /** The lot of a choice the server refused, until the page shows region one there. */
      let droppedLot: string | null = null

      const read = () => {
        page = { at: server.revision(), regions: server.read() }
        rerender(page)
        if (page.regions.some((item) => item.id === 'one' && item.lot_id === droppedLot)) {
          droppedLot = null
        }
      }

      /** Whether the page shows this region as the same item as region one, or as one itself. */
      const shownWithOne = (id: string) => {
        const rootOf = (wanted: string) => {
          const shown = page.regions.find((item) => item.id === wanted)
          return shown && (shown.same_item_as ?? shown.id)
        }

        return rootOf(id) !== undefined && rootOf(id) === rootOf('one')
      }

      /**
       * The revision that last moved region one, or marked a region the page shows in its group.
       * A photo that is removed can hide the rest of the group from the page.
       */
      let touchedAt = 0
      let chosen: { lot: string; at: number } | null = null
      /** The group changed in a way that may drop the choice, but need not. */
      let mayDrop = false

      for (const each of steps) {
        switch (each.do) {
          case 'choose':
            if (!server.get('one').photoRemoved && server.get('one').lot !== each.lot) {
              read()
              act(() => result.current.choose(each.lot))
              chosen = { lot: each.lot, at: page.at }
              mayDrop = false
              droppedLot = null
            }
            break
          case 'read':
            read()
            break
          case 'move':
            if (!server.get(each.id).photoRemoved) {
              const grouped = server.groupOf('one').some((item) => item.id === each.id)
              server.move(each.id, each.lot)
              if (each.id === 'one') {
                touchedAt = server.revision()
              } else if (grouped) {
                mayDrop = true
              }
            }
            break
          case 'mark':
            if (!server.get(each.id).photoRemoved && !server.get(each.as).photoRemoved) {
              const left = server.groupOf('one').some((item) => item.id === each.id)
              const marked = server.mark(each.id, each.as)
              const joined = marked && server.groupOf('one').some((item) => item.id === each.id)
              if (joined && (shownWithOne(each.id) || shownWithOne(each.as))) {
                touchedAt = server.revision()
              } else if (joined || (marked && left)) {
                mayDrop = true
              }
            }
            break
          case 'remove-photo':
          case 'restore-photo':
            server.get(each.id).photoRemoved = each.do === 'remove-photo'
            mayDrop = true
            break
          case 'send': {
            const value = result.current.value
            // The server refuses a revision that is not the newest, so only a current page can save.
            if (!value || page.at !== server.revision()) {
              break
            }
            expect(chosen!.at).toBeGreaterThanOrEqual(touchedAt)
            const taken = server.isAsShown('one', shownRegion(page.regions, 'one')!)
            await act(() =>
              result.current.send(async () => {
                // A photo removed or restored since the read is for the server to notice.
                if (!taken) {
                  return false
                }
                if (each.answer !== 'refused') {
                  server.move('one', value)
                  touchedAt = server.revision()
                }
                if (each.readFirst) {
                  read()
                }
                return each.answer === 'saved'
              }),
            )
            read()
            if (!taken) {
              // The page now shows what changed, so the operator chooses again.
              expect(result.current).toMatchObject({ value: '', dropped: true })
              chosen = null
              droppedLot = value
              refused += 1
            } else if (each.answer === 'saved') {
              chosen = null
            }
            break
          }
        }

        // Nothing about the region changed, so the operator's choice is still there.
        if (chosen && chosen.at >= touchedAt && !mayDrop) {
          expect(result.current.value).toBe(chosen.lot)
        }
        if (!chosen) {
          expect(result.current).toMatchObject({ value: '', dropped: droppedLot !== null })
        }
      }
      unmount()
    },
  )
  // The steps reach a photo removed or restored between a choice and its save.
  expect(refused).toBeGreaterThan(0)
})
