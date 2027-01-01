import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import App from './App'
import { discardUnsavedStores } from './lifecycle/unsaved-work'
import { editPending } from './processing/pending-messages'
import { snapshots } from './queries/snapshots'
import {
  batchId,
  bootstrapsServed,
  fakeSockets,
  fakeTime,
  FakeSocket,
  fixture,
  pastDebounce,
  restoredHistory,
  warmUpBatchRoute,
  writesSent,
} from './test/app-feature'
import { deferred } from './test/deferred'
import { networkFailure } from './test/fake-intake'
import { render } from './test/render'
import { fakeSessionChannel } from './test/session-channel'
import { AUTHORIZATION, fakeTab, signInServer } from './test/sign-in-server'

const { reloadPage } = vi.hoisted(() => ({ reloadPage: vi.fn() }))
vi.mock('#/browser/reload-page', () => ({ reloadPage }))

beforeAll(warmUpBatchRoute)

let channel: ReturnType<typeof fakeSessionChannel>

beforeEach(() => {
  channel = fakeSessionChannel()
  reloadPage.mockReset()
})

afterEach(() => {
  discardUnsavedStores()
  snapshots.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  history.replaceState(null, '', '/')
})

const refocus = () => act(() => void window.dispatchEvent(new Event('focus')))

const heading = (name: string | RegExp) => screen.findByRole('heading', { name })

const button = (name: string | RegExp) => screen.findByRole('button', { name })

const DENIED = 'Your InvenTree account does not have the permissions required to use Bench Intake'

const storedReads = () =>
  Object.keys(sessionStorage).filter((key) => key.startsWith('bench-intake.snapshot.'))

describe('a tab that has shown no workspace', () => {
  test('signed out, it offers sign-in and says nothing of the workspace', async () => {
    history.replaceState(null, '', `/#${batchId}/batch`)
    signInServer()
    render(<App />)
    expect(await heading('Sign in to Bench Intake')).toBeVisible()
    expect(screen.queryByText(fixture.title)).toBeNull()
    expect(screen.queryByRole('button', { name: /Dev mode/ })).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  test('it waits for InvenTree’s tab, then carries on by itself', async () => {
    const user = userEvent.setup()
    history.replaceState(null, '', `/#${batchId}/batch`)
    const { signIn, sent } = signInServer()
    const tab = fakeTab()
    render(<App />)
    await user.click(await button(/^Sign in with InvenTree/))

    expect(await heading('Finish in the InvenTree tab')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for you to sign in…')
    expect(tab.location.replace).toHaveBeenCalledWith(AUTHORIZATION)
    expect(sent('sign-in')[0].body).toEqual({ return_path: `/#${batchId}/batch` })
    expect(screen.getByRole('link', { name: 'Open the tab' })).toHaveAttribute(
      'href',
      AUTHORIZATION,
    )

    // InvenTree may leave the operator on its own page, so the button goes again.
    await user.click(await button(/^Sign in with InvenTree/))
    await waitFor(() => expect(sent('sign-in')).toHaveLength(2))

    signIn()
    channel.hear('signed_in')
    expect(await screen.findByLabelText('Batch title')).toBeVisible()
    expect(channel.sent).toContain('signed_in')
  })

  test.each([
    ['failed', /Sign-in didn’t finish/],
    ['unavailable', /InvenTree couldn’t be reached/],
    ['access_denied', /That InvenTree account can’t use this Bench Intake/],
  ])(
    'back from a sign-in that ended with %s, it says so and tidies the address',
    async (reason, text) => {
      history.replaceState(null, '', `/?sign_in=${reason}`)
      signInServer()
      render(<App />)
      expect(await screen.findByRole('alert')).toHaveTextContent(text)
      expect(await button(/^Sign in with InvenTree/)).toBeEnabled()
      expect(location.search).toBe('')
    },
  )

  test('denied, it lists what is missing, and checking again asks InvenTree', async () => {
    const user = userEvent.setup()
    const { signIn, state } = signInServer()
    signIn('access_denied')
    state.missing = ['stock.add', 'stock.change', 'purchase_order.change']
    render(<App />)
    expect(await heading(DENIED)).toBeVisible()
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Stockadd, change',
      'Purchase orderschange',
    ])
    expect(screen.queryByText(fixture.title)).toBeNull()

    state.nextCheck = 'configured'
    await user.click(await button('Check again'))
    expect(await screen.findByText(fixture.title)).toBeVisible()
  })

  test('unverified, it never says a permission is missing', async () => {
    const { signIn } = signInServer()
    signIn('access_unverified')
    render(<App />)
    expect(await heading('Your access couldn’t be checked')).toBeVisible()
    expect(await button('Try again')).toBeEnabled()
    expect(await button('Sign out')).toBeEnabled()
    expect(screen.queryByText(/Missing/)).toBeNull()
  })

  test('not set up, it points to the log and the guide', async () => {
    const { state } = signInServer()
    state.ready = false
    render(<App />)
    expect(await heading('Sign-in isn’t set up yet')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull()
  })

  test('returning to it asks again, as the other tab may have signed in unheard', async () => {
    const { signIn } = signInServer()
    render(<App />)
    await heading('Sign in to Bench Intake')
    signIn()
    refocus()
    expect(await screen.findByText(fixture.title)).toBeVisible()
  })

  test('an allowed answer from before a sign-out in another tab is not used', async () => {
    const { server, state, bootstrap } = signInServer({ signedIn: true })
    const held = deferred<void>()
    let asked = 0
    server.on('GET /api/v1/bootstrap', async (request) => {
      const answer = bootstrap(request)
      asked += 1
      if (asked === 1) {
        await held.promise
      }
      return answer
    })
    render(<App />)
    await waitFor(() => expect(asked).toBe(1))
    state.session = null
    channel.hear('signed_out')
    await act(async () => held.resolve())
    expect(await heading('Sign in to Bench Intake')).toBeVisible()
    expect(screen.queryByText(fixture.title)).toBeNull()
  })
})

/** An open batch page with an unsaved title. */
async function editing({ sockets = false } = {}) {
  const user = fakeTime()
  history.replaceState(null, '', `/#${batchId}/batch`)
  const world = signInServer({ signedIn: true })
  if (sockets) {
    fakeSockets()
  }
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await waitFor(() => expect(title.closest('[inert]')).toBeNull())
  if (sockets) {
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    FakeSocket.opened.at(-1)!.open()
  }
  return { ...world, user, view, title }
}

type Editing = Awaited<ReturnType<typeof editing>>

/** Typed within the save's debounce, so nothing is sent unless the test waits for it. */
async function typeUnsaved({ user, title }: Editing) {
  await user.clear(title)
  await user.type(title, 'UNSAVED')
}

function expectKept({ title }: Editing) {
  expect(title).toBeInTheDocument()
  expect(title).toHaveValue('UNSAVED')
}

const saves = () => writesSent().filter((request) => request.path.endsWith('/edits'))

describe('an open page keeps its work', () => {
  test('the session ends: paused, with sign-in in a new tab, and the edit saves afterwards', async () => {
    const page = await editing({ sockets: true })
    const tab = fakeTab()
    await typeUnsaved(page)
    page.endSession()
    FakeSocket.opened.at(-1)!.drop(1008)

    expect(await screen.findByText('Your session has ended.')).toBeVisible()
    expect(page.title).toBeVisible()
    expectKept(page)
    const before = saves().length
    await pastDebounce()
    expect(saves()).toHaveLength(before)

    await page.user.click(await button(/^Sign in with InvenTree/))
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(AUTHORIZATION))
    expect(await screen.findByText('Waiting for you to sign in…')).toBeVisible()
    page.signIn()
    channel.hear('signed_in')
    await waitFor(() => expect(screen.queryByText('Your session has ended.')).toBeNull())
    expectKept(page)
    await pastDebounce()
    expect(page.server.accepted).toEqual([])
    await page.user.click(await button('Try the same save again'))
    await waitFor(() => expect(page.server.accepted).toHaveLength(1))
  })

  test('InvenTree can’t answer: paused, and checking again carries on', async () => {
    const page = await editing({ sockets: true })
    await typeUnsaved(page)
    page.setAccess('access_unverified')
    FakeSocket.opened.at(-1)!.drop(1008)
    expect(await screen.findByText('InvenTree can’t confirm your access.')).toBeVisible()
    expectKept(page)

    page.state.nextCheck = 'configured'
    await page.user.click(await button('Check again'))
    await waitFor(() => expect(screen.queryByText(/can’t confirm your access/)).toBeNull())
    expect(page.title).toBeVisible()
    expectKept(page)
  })

  test('denied: covered through every other refusal until access returns', async () => {
    const page = await editing()
    await typeUnsaved(page)
    page.setAccess('access_denied')
    expect(await heading(DENIED)).toBeVisible()
    expect(await heading(DENIED)).toHaveFocus()
    expect(page.title).not.toBeVisible()
    expect(screen.getByText('Your unsaved edits are kept in this tab.')).toBeVisible()
    expect(storedReads()).toEqual([])

    page.setAccess('access_unverified')
    refocus()
    expect(await heading('Your access couldn’t be checked')).toBeVisible()
    expect(page.title).not.toBeVisible()

    page.endSession()
    refocus()
    expect(await heading('Your session has ended')).toBeVisible()
    expect(page.title).not.toBeVisible()

    page.state.ready = false
    refocus()
    expect(await heading('Sign-in isn’t set up yet')).toBeVisible()
    expect(page.title).not.toBeVisible()

    page.state.ready = true
    page.signIn()
    refocus()
    await waitFor(() => expect(page.title).toBeVisible())
    expectKept(page)
  })

  test('the server restarts without its sign-in settings: paused', async () => {
    const page = await editing({ sockets: true })
    await typeUnsaved(page)
    page.state.ready = false
    FakeSocket.opened.at(-1)!.drop(1006)
    expect(await screen.findByText('Sign-in isn’t set up on this server any more.')).toBeVisible()
    expectKept(page)
  })

  test('signed out in another tab: covered, and signing in again brings the edit back', async () => {
    const page = await editing()
    await typeUnsaved(page)
    page.endSession()
    channel.hear('signed_out')
    expect(await heading('You signed out in another tab')).toBeVisible()
    expect(page.title).not.toBeVisible()
    expect(storedReads()).toEqual([])
    // The sign-out's own fresh read has come back refused by now.
    await waitFor(() => expect(bootstrapsServed()).toBeGreaterThan(1))
    expect(page.title).not.toBeVisible()

    page.signIn()
    channel.hear('signed_in')
    await waitFor(() => expect(page.title).toBeVisible())
    expectKept(page)
  })

  test('discarding after a sign-out in another tab clears the page', async () => {
    const page = await editing()
    await typeUnsaved(page)
    page.endSession()
    channel.hear('signed_out')
    await page.user.click(await button('Discard edits'))
    expect(await heading('You’re signed out of Bench Intake')).toBeVisible()
    expect(page.title).not.toBeInTheDocument()

    page.signIn()
    channel.hear('signed_in')
    expect(await screen.findByLabelText('Batch title')).toHaveValue(fixture.title)
  })

  test('an unconfirmed message alone is enough to cover rather than clear', async () => {
    const page = await editing()
    act(() => editPending(`${batchId}:job`, 'Check the reel'))
    page.endSession()
    channel.hear('signed_out')
    expect(await heading('You signed out in another tab')).toBeVisible()
    expect(page.title).toBeInTheDocument()
  })

  test('with nothing unsaved a sign-out in another tab clears this one, stored reads included', async () => {
    const page = await editing()
    await waitFor(() => expect(storedReads()).not.toEqual([]))
    page.endSession()
    channel.hear('signed_out')
    expect(await heading('You’re signed out of Bench Intake')).toBeVisible()
    expect(page.title).not.toBeInTheDocument()
    expect(storedReads()).toEqual([])
  })

  test('an allowed answer already on its way when another tab signs out stays unused', async () => {
    const page = await editing()
    const held = deferred<void>()
    let holding = true
    page.server.on('GET /api/v1/bootstrap', async (request) => {
      const answer = page.bootstrap(request)
      if (holding) {
        await held.promise
      }
      return answer
    })
    await typeUnsaved(page)
    // Another tab signed in again, so this one asks while still allowed.
    channel.hear('signed_in')
    page.endSession()
    channel.hear('signed_out')
    holding = false
    await act(async () => held.resolve())
    expect(await heading('You signed out in another tab')).toBeVisible()
    expect(page.title).not.toBeVisible()
    page.server.intake.abandon()
  })

  test('a save with an out-of-date token is refused, keeps the edit and works on another try', async () => {
    const page = await editing({ sockets: true })
    // Signed in again from another tab, whose news never arrived.
    page.signIn()
    await typeUnsaved(page)
    await pastDebounce()
    expect(await screen.findByText(/your access couldn’t be confirmed/)).toBeVisible()
    expect(screen.queryByRole('heading', { name: DENIED })).toBeNull()
    expectKept(page)

    await page.user.click(await button('Try the same save again'))
    await waitFor(() => expect(page.server.accepted).toHaveLength(1))
  })

  test('another operator or InvenTree: it warns, and reloads only when told to', async () => {
    const page = await editing()
    page.server.identity.target_id = '70000000-0000-4000-8000-0000000000cc'
    await typeUnsaved(page)
    page.endSession()
    page.signIn()
    channel.hear('signed_in')
    expect(
      await screen.findByText('This server now has another operator or InvenTree.'),
    ).toBeVisible()
    expectKept(page)
    expect(reloadPage).not.toHaveBeenCalled()
    await page.user.click(await button('Discard edits and reload'))
    expect(reloadPage).toHaveBeenCalledOnce()
  })

  test('another operator or InvenTree with nothing unsaved reloads at once', async () => {
    const page = await editing()
    page.server.identity.target_id = '70000000-0000-4000-8000-0000000000cc'
    page.signIn()
    channel.hear('signed_in')
    await waitFor(() => expect(reloadPage).toHaveBeenCalled())
  })

  test('a restore ends the session: the page says so, and loading it leads to sign-in', async () => {
    const page = await editing()
    await typeUnsaved(page)
    page.endSession()
    page.server.setPhase('online', { history: restoredHistory })
    refocus()
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expectKept(page)
    const load = await button('Discard unsaved input and load the restored data')
    await waitFor(() => expect(load).toBeEnabled())
    await page.user.click(load)
    expect(await heading('Sign in to Bench Intake')).toBeVisible()
    expect(page.title).not.toBeInTheDocument()

    page.signIn()
    channel.hear('signed_in')
    expect(await screen.findByLabelText('Batch title')).toBeVisible()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  })
})

describe('signing out', () => {
  const openAccount = async (user: Editing['user']) => {
    await user.click(await button('Account'))
    return screen.findByRole('dialog', { name: 'Account' })
  }

  test('with nothing unsaved it signs out at once, clears this tab and tells the others', async () => {
    const page = await editing()
    const account = await openAccount(page.user)
    expect(account).toHaveTextContent('Signed in with InvenTree')
    expect(account).toHaveTextContent('Ends after 12 hours without use.')
    await page.user.click(within(account).getByRole('button', { name: 'Sign out' }))
    expect(await heading('You’re signed out of Bench Intake')).toBeVisible()
    expect(screen.getByText(/may still be logged in to InvenTree/)).toBeVisible()
    expect(page.sent('sign-out')).toHaveLength(1)
    expect(channel.sent).toContain('signed_out')
    expect(storedReads()).toEqual([])
  })

  test('it asks before losing unsaved edits', async () => {
    const page = await editing()
    await typeUnsaved(page)
    page.setAccess('access_unverified')
    await openAccount(page.user)
    await page.user.click(await button('Sign out'))
    const dialog = await screen.findByRole('dialog', {
      name: 'Sign out and lose your unsaved edits?',
    })
    await page.user.click(within(dialog).getByRole('button', { name: 'Keep working' }))
    expectKept(page)
    expect(page.sent('sign-out')).toHaveLength(0)

    await openAccount(page.user)
    await page.user.click(await button('Sign out'))
    await page.user.click(await button('Sign out and discard'))
    expect(await heading('You’re signed out of Bench Intake')).toBeVisible()
    expect(page.title).not.toBeInTheDocument()
  })

  test('a sign-out the server didn’t confirm tells nobody and keeps the page', async () => {
    const page = await editing()
    page.server.intake.on('POST /api/v1/session/sign-out', () => networkFailure())
    await openAccount(page.user)
    await page.user.click(await button('Sign out'))
    expect(await screen.findByText('Sign-out didn’t work. Try again.')).toBeVisible()
    expect(page.title).toBeInTheDocument()
    expect(channel.sent).not.toContain('signed_out')
  })
})
