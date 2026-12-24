import type { ComponentProps } from 'react'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { expect, test, vi } from 'vitest'
import type { AgentProviderId } from '@invimport/contracts'
import { catalogViews } from '#/agents/model-catalog'
import type { KeyCardStatus, ProviderCardStatus } from '#/components/agents/useProviderStatus'
import { AgentsPageContext } from '#/context'
import { agentSettings } from '#/test/agent-settings'
import { hold } from '#/test/credential-api'
import { modelCatalog, providerCatalog, CLAUDE_MODELS } from '#/test/model-catalog'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { credentialView, type CredentialInputs } from './credential-view'
import { pageValues, type PageValues } from './page-draft'
import { ProviderCard } from './ProviderCard'
import type { AgentsPage } from './useAgentsPage'

type Props = ComponentProps<typeof ProviderCard>

const signedIn: ProviderCardStatus = {
  pill: { word: 'Signed in', tone: 'ok', glyph: '✓' },
  savedAt: null,
  checkedAt: null,
  refreshing: false,
  announcement: 'Signed in',
  failedAt: null,
}
const keySaved: KeyCardStatus = {
  pill: { word: 'Key saved', tone: 'ok', glyph: '✓' },
  savedAt: null,
  checkedAt: null,
  refusedAt: null,
}
const failing: ProviderCardStatus = {
  ...signedIn,
  pill: { word: 'Status unavailable', tone: 'warn', glyph: '!' },
}
const AT = '2026-12-17T01:00:00.000Z'

type Shown = Partial<Props> & {
  method?: 'api_key' | 'subscription'
  known?: Partial<CredentialInputs>
  problems?: AgentsPage['problems']
  changes?: string[]
}

/** The card over a real form holding the saved settings. */
function show({
  method = 'subscription',
  known,
  problems = [],
  changes = [],
  ...props
}: Shown = {}) {
  const provider = props.provider ?? 'claude'
  const settings = agentSettings('7', { provider, authentication: method, model: 'opus' })
  const edited = vi.fn()
  const [onCheckAgain, onReadAgain] = [vi.fn(), vi.fn()]
  const values: { now?: () => PageValues } = {}
  const catalogs = props.catalogs ?? catalogViews(modelCatalog(), true)

  function Card(extra: Partial<Props>) {
    const form = useForm<PageValues>({ defaultValues: pageValues(settings) })
    values.now = form.getValues
    const page = {
      form,
      edited,
      problems,
      changes: changes.map((key) => ({ key, label: key })),
      credential: (asked: string, by: string) => {
        expect([asked, by]).toEqual([
          provider,
          form.getValues(`providers.${provider}.authentication`),
        ])

        return credentialView({
          draft: null,
          applied: undefined,
          sent: null,
          sending: false,
          status: true,
          failed: false,
          ...known,
        })
      },
    } as unknown as AgentsPage

    return (
      <AgentsPageContext.Provider value={page}>
        <ProviderCard
          provider={provider}
          status={signedIn}
          keyStatus={keySaved}
          checking={false}
          checkProblem={null}
          onCheckAgain={onCheckAgain}
          credential={<button type="button">Replace token…</button>}
          catalogs={catalogs}
          onReadAgain={onReadAgain}
          {...props}
          {...extra}
        />
      </AgentsPageContext.Provider>
    )
  }

  const view = render(<Card />)

  const saved = () => values.now!().providers[provider as AgentProviderId]

  return {
    edited,
    onCheckAgain,
    onReadAgain,
    saved,
    update: (extra: Partial<Props>) => view.rerender(<Card {...extra} />),
  }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

const card = () => screen.getByRole('group', { name: 'Claude' })

const credential = () => within(screen.getByRole('group', { name: 'Claude credential' }))

async function help(name = 'About Claude’s sign-in') {
  await userEvent.click(button(name))
}

test('turning a provider on or off changes nothing else', async () => {
  const { edited, saved } = show()
  const before = saved()
  await userEvent.click(screen.getByRole('switch', { name: 'On' }))
  expect(saved()).toEqual({ ...before, enabled: false })
  expect(edited).toHaveBeenCalledOnce()
})

test('the card describes itself with the status of the sign-in method shown', async () => {
  const { edited, saved } = show()
  expect(card()).toHaveAccessibleDescription(/Signed in/)
  await userEvent.click(screen.getByRole('button', { name: 'API key' }))
  expect(saved().authentication).toBe('api_key')
  expect(edited).toHaveBeenCalledOnce()
  expect(card()).toHaveAccessibleDescription(/Key saved/)
})

test('a sound sign-in offers no second check, and notes nothing', () => {
  show()
  expect(credential().queryByText(/unsaved|on save|not confirmed|Couldn’t|Refused/)).toBeNull()
  expect(screen.queryByText(/earlier sign-in|just now/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
})

test('a failed check can be run again, but not twice at once', async () => {
  const { onCheckAgain, update } = show({ status: failing })
  await userEvent.click(button('Check again'))
  expect(onCheckAgain).toHaveBeenCalledOnce()
  update({ checking: true })
  await userEvent.click(button('Check again'))
  expect(onCheckAgain).toHaveBeenCalledOnce()
})

test('when Check again goes, the focus it held stays in the card', () => {
  const { update } = show({ status: failing })
  act(() => button('Check again').focus())
  update({ status: signedIn })
  expect(button('About Claude’s sign-in')).toHaveFocus()
})

test('focus elsewhere is left alone when the check stops failing', () => {
  const { update } = show({ status: failing })
  act(() => button('Check again').focus())
  act(() => button('Replace token…').focus())
  update({ status: signedIn })
  expect(button('Replace token…')).toHaveFocus()
})

const newKey = { kind: 'hold', hold: hold(1, { authentication: 'subscription' }) } as const
const remove = { kind: 'remove' } as const

test.each<[string, Partial<CredentialInputs>, string, RegExp]>([
  ['a replacement', { draft: newKey }, 'New token · unsaved', /replaces what is in place/],
  ['a first one', { draft: newKey, status: false }, 'New token · unsaved', /is put in use when/],
  [
    'one a lost save carries',
    { draft: newKey, sent: newKey },
    'New token · save not confirmed',
    /may already be in use/,
  ],
  ['a removal', { draft: remove }, 'Removed on save', /The token is removed when you save/],
  [
    'a removal a lost save carries',
    { draft: remove, sent: remove },
    'Removal · save not confirmed',
    /may already be in use/,
  ],
])('%s is noted, and explained in the help', async (_case, known, note, words) => {
  show({ known })
  expect(credential().getByText(note)).toBeVisible()
  await help()
  expect(screen.getByText(words)).toBeVisible()
})

test.each<[string, Partial<CredentialInputs>, string]>([
  ['a draft', { draft: remove }, 'Signs out on save'],
  ['a lost save', { draft: remove, sent: remove }, 'Sign-out · save not confirmed'],
])('Codex’s sign-out in %s is called that', (_case, known, note) => {
  show({ provider: 'codex', known })
  expect(screen.getByText(note)).toBeVisible()
})

test.each<[string, Shown, RegExp]>([
  ['a check that runs', { status: { ...signedIn, refreshing: true } }, /^Checking…$/],
  [
    'a session that couldn’t sign in',
    { status: { ...signedIn, failedAt: AT } },
    /^Session sign-in failed/,
  ],
  ['a refused key', { method: 'api_key', keyStatus: { ...keySaved, refusedAt: AT } }, /^Refused ·/],
  ['a check that didn’t run', { checkProblem: 'The agent VM is off.' }, /^Couldn’t check$/],
])('%s stays in view beside the credential', (_case, shown, words) => {
  show(shown)
  expect(credential().getByText(words)).toBeVisible()
})

test('the other sign-in method’s trouble isn’t shown', () => {
  show({ method: 'api_key', status: { ...signedIn, refreshing: true, failedAt: AT } })
  expect(credential().queryByText(/Checking|failed/)).toBeNull()
})

test('a check that didn’t run is announced with the provider’s name', () => {
  show({ checkProblem: 'The agent VM is off.' })
  expect(said()).toContain('Claude: The agent VM is off.')
})

test('what Save refused is shown at the field it refused', () => {
  show({
    problems: [
      { key: 'credentials.claude.subscription', text: 'This token ran out.' },
      { key: 'providers.claude.default_model', text: 'Choose a model.' },
    ] as AgentsPage['problems'],
  })
  expect(credential().getByText('This token ran out.')).toBeVisible()
  const model = within(screen.getByRole('group', { name: 'Default model and effort' }))
  expect(model.getByText('Choose a model.')).toBeVisible()
})

const said = () => screen.getAllByRole('status').map((region) => region.textContent)

test('only the shown method’s sign-in check is announced', async () => {
  show({ status: { ...signedIn, announcement: 'Claude is signed in' } })
  expect(said()).toContain('Claude is signed in')
  await userEvent.click(screen.getByRole('button', { name: 'API key' }))
  expect(said()).not.toContain('Claude is signed in')
})

test.each([
  ['subscription', 'Claude sessions sign in with your subscription.'],
  ['api_key', 'Claude sessions sign in with an API key.'],
] as const)('the help says how sessions sign in by %s', async (method, words) => {
  show({ method })
  await help()
  expect(screen.getByText(words)).toBeVisible()
})

const reads = {
  asked: { claude: false, codex: false },
  overdue: { claude: false, codex: false },
  refused: { claude: null, codex: null },
}

test('a read that couldn’t start is said in view, in the help and aloud', async () => {
  const refused = { ...reads, refused: { claude: 'The agent VM is off.', codex: null } }
  show({ catalogs: catalogViews(modelCatalog(), true, undefined, refused) })
  expect(screen.getByText('Couldn’t start the read')).toBeVisible()
  expect(said()).toContain('Claude: The agent VM is off.')
  await help('About Claude’s model list')
  expect(screen.getByText('The agent VM is off.')).toBeVisible()
})

test('a read under way says so on its button', async () => {
  const asked = { ...reads, asked: { claude: true, codex: false } }
  show({ catalogs: catalogViews(modelCatalog(), true, undefined, asked) })
  await help('About Claude’s model list')
  expect(button('Reading…')).toHaveAttribute('aria-disabled', 'true')
})

test('a default model is chosen for this provider', async () => {
  const { edited, saved } = show()
  await pickOption(userEvent.setup(), 'Default model', /^Sonnet 5\.5/)
  expect(saved().default_model).toBe('claude-sonnet-5-5')
  expect(edited).toHaveBeenCalled()
})

test('a changed field is marked', () => {
  show({ changes: ['providers.claude.enabled'] })
  expect(within(card()).getAllByRole('img', { name: 'Changed, not saved' })).toHaveLength(1)
})

test('the model list can be read again from its help', async () => {
  const { onReadAgain } = show()
  await help('About Claude’s model list')
  await userEvent.click(button('Read again'))
  expect(onReadAgain).toHaveBeenCalledExactlyOnceWith('claude')
})

test.each([
  ['failed', 'Couldn’t read the list just now'],
  ['stale_sign_in', 'List from an earlier sign-in'],
] as const)('a list that is %s warns in view', (state, words) => {
  show({
    catalogs: catalogViews(
      modelCatalog({ claude: providerCatalog(CLAUDE_MODELS, { state }) }),
      true,
    ),
  })
  expect(screen.getByText(words)).toBeVisible()
})
