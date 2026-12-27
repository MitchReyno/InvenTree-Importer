import { expect, test } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import type { BootstrapDto } from '@invimport/contracts'
import { signInBootstrapReply } from '@invimport/contracts/testing'
import { deferred } from '#/test/deferred'
import { usingLatestAccess } from './latest-access'
import { createPageAccess, type PageAccess } from './page-access'

const STATUSES = [
  'configured',
  'access_denied',
  'access_unverified',
  'sign_in_required',
  'setup_required',
] as const
const OTHER_TARGET = '70000000-0000-4000-8000-0000000000cc'

const step = fc.oneof(
  // A whole read, so refusals follow one another often.
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant('read' as const),
      status: fc.constantFrom(...STATUSES),
      moved: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('ask' as const) }) },
  // The server decides as the request reaches it, which may be long before its answer arrives.
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('server' as const),
      status: fc.constantFrom(...STATUSES),
      moved: fc.boolean(),
    }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('deliver' as const), which: fc.nat(3) }) },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom('signed_out_elsewhere' as const, 'edit' as const) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constantFrom('sign_out_here' as const, 'discard' as const) }),
  },
)

/** Lets an arrived answer reach the page. No timers are involved, so microtasks are enough. */
async function settled() {
  for (let turn = 0; turn < 10; turn += 1) {
    await Promise.resolve()
  }
}

test('whatever order answers and sign-outs arrive in, only a later grant shows the workspace', async () => {
  await check(
    'frontend/page-access',
    'overlapping',
    [fc.array(step, { minLength: 4, maxLength: 40 })],
    async (steps) => {
      let clock = 0
      let unsaved = false
      let server = { status: 'configured' as (typeof STATUSES)[number], moved: false }
      /** When the page last heard that a session ended. */
      let endedAt = -1
      /** Whether a denial or sign-out has hidden the workspace since access was last granted. */
      let hidden = false
      const out: { sentAt: number; answer: BootstrapDto; arrive: () => void }[] = []
      let granted: { sentAt: number; answer: BootstrapDto } | undefined
      const changes: { before: PageAccess; page: PageAccess; by: typeof granted }[] = []
      const access = createPageAccess((page, before) => changes.push({ page, before, by: granted }))

      const read = usingLatestAccess(access, () => {
        const reply = deferred<BootstrapDto>()
        const answer = signInBootstrapReply({
          status: server.status,
          ...(server.moved ? { target_id: OTHER_TARGET } : {}),
        })
        const request = { sentAt: ++clock, answer, arrive: () => reply.resolve(answer) }
        out.push(request)
        return reply.promise.then((value) => {
          granted = request
          return value
        })
      })

      for (const each of steps) {
        const before = access.current()
        switch (each.do) {
          case 'ask':
            // One at a time, as App's query is; a second joins the first.
            if (out.length === 0) {
              void read(undefined)
            }
            break
          case 'read':
            server = { status: each.status, moved: each.moved }
            out.splice(0).forEach(({ arrive }) => arrive())
            await settled()
            void read(undefined)
            out.splice(0).forEach(({ arrive }) => arrive())
            break
          case 'server':
            server = { status: each.status, moved: each.moved }
            break
          case 'deliver':
            out.splice(each.which % Math.max(1, out.length), 1).forEach(({ arrive }) => arrive())
            break
          case 'edit':
            unsaved ||= before.view === 'working'
            break
          case 'signed_out_elsewhere':
            access.noteNews()
            endedAt = ++clock
            access.apply({ type: 'signed_out_elsewhere', unsaved })
            break
          case 'sign_out_here':
          case 'discard':
            access.noteNews()
            endedAt = ++clock
            unsaved = false
            access.apply({
              type: 'cleared',
              signedOut: each.do === 'discard' ? 'elsewhere' : 'here',
            })
            break
        }
        await settled()

        for (const { page, before: from, by } of changes.splice(0)) {
          if (page.view === 'working' && from.view !== 'working') {
            // Only a grant asked for after the last sign-out heard brings the workspace back.
            expect(by!.answer.status).toBe('configured')
            expect(by!.sentAt).toBeGreaterThan(endedAt)
            hidden = false
          }
          hidden ||= page.answer?.status === 'access_denied' || page.signedOut !== null
          if (hidden) {
            expect(['covered', 'new']).toContain(page.view)
          }
        }
        const page = access.current()
        // Unsaved edits stay mounted until this page is told to drop them.
        if (unsaved) {
          expect(page.shown).toBeDefined()
          expect(page.view).not.toBe('new')
        }
      }
    },
  )
}, 60_000)
