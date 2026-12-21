import { useRef, useState } from 'react'
import type {
  AgentCredentialMethod,
  AgentProviderId,
  CredentialHoldDto,
} from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { Button } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { CardCredentialDialog } from './CardCredentialDialog'
import { credentialButton, type CredentialView } from './credential-view'
import { credentialNoun } from './page-draft'

type Props = {
  client: ReturnType<typeof agentsClient>
  provider: AgentProviderId
  /**
   * This profile runs agents on the host, where credentials live outside the app. Undefined
   * until the status has said which kind of profile this is.
   */
  host: boolean | undefined
}

/** A dialog a card has open: its sign-in method, and the kind of profile it was opened on. */
type Opened = { method: AgentCredentialMethod; host: boolean }

/** The button's label when one is in place and stays, and when the card has none to keep. */
const LABEL = {
  'claude.subscription': { replace: 'Subscription token…', add: 'Add subscription token…' },
  'claude.api_key': { replace: 'Replace API key…', add: 'Add API key…' },
  'codex.subscription': { replace: 'Sign in to ChatGPT…', add: 'Sign in to ChatGPT…' },
  'codex.api_key': { replace: 'Replace API key…', add: 'Add API key…' },
} as const

/** What Undo takes back, for a screen reader: the visible label says only "Undo". */
function undoes(view: CredentialView, noun: string) {
  if (view.pending === 'remove') {
    return noun === 'sign-in' ? 'Undo the sign-out' : `Undo removing the ${noun}`
  }

  return `Undo the new ${noun}`
}

/**
 * The credential button of one provider card, for the sign-in method the card shows, and the
 * dialog it opens. What a dialog checks is added to the page's draft; sign-out and removal are
 * draft changes too, and Undo takes any of them back. Nothing is in place until the page saves.
 */
export function CardCredential({ client, provider, host }: Props) {
  const page = useAgentsPageDraft()
  const method = page.form.watch(`providers.${provider}.authentication`)
  const view = page.credential(provider, method)
  // Only closing the open dialog, or using what it checked, ends it: a status read that changes
  // the button leaves it open, and it stays the kind of dialog it was opened as.
  const [opened, setOpened] = useState<Opened | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const offer = credentialButton(view, { provider, method, host })
  const keeps = offer.does === 'open' && offer.keeps
  const label = LABEL[`${provider}.${method}`][keeps ? 'replace' : 'add']
  // Says only which credential it is: on a host profile, and while what is in place is unknown.
  const plainLabel = method === 'api_key' ? 'API key…' : 'Sign-in…'
  const plain = host === true || offer.does === 'wait'

  function press() {
    if (offer.does === 'wait' || host === undefined) {
      return
    }
    if (offer.does === 'sign_out') {
      remove(method)

      return
    }
    setOpened({ method, host })
  }

  function use(changed: AgentCredentialMethod, hold: CredentialHoldDto) {
    const { hold_id, checked_at, expires_at, model_count, models } = hold
    page.setCredential(provider, changed, {
      kind: 'hold',
      hold: { hold_id, checked_at, expires_at, model_count, models },
    })
    setOpened(null)
  }

  /** Removes what is in place, on save; with nothing in place, drops the drafted credential. */
  function remove(changed: AgentCredentialMethod) {
    const inPlace = page.credential(provider, changed).inPlace === 'yes'
    if (inPlace) {
      page.setCredential(provider, changed, { kind: 'remove' })
    } else {
      page.undoCredential(provider, changed)
    }
    setOpened(null)
  }

  function undo() {
    page.undoCredential(provider, method)
    // Undo goes with the change it took back; the focus it held stays on the card.
    button.current?.focus()
  }

  return (
    <>
      {/* One button whatever it does, so a dialog that outlives its label returns focus to it. */}
      <Button
        ref={button}
        variant={offer.does === 'open' && !offer.keeps ? 'primary' : 'secondary'}
        // Which dialog it opens isn't known until the status says what kind of profile this is.
        disabledReason={offer.does === 'wait' ? offer.reason : undefined}
        reasonDisplay="quiet"
        onClick={press}
      >
        {plain && plainLabel}
        {!plain && (offer.does === 'sign_out' ? 'Sign out' : label)}
      </Button>
      {view.undoable && (
        <Button
          size="sm"
          variant="link"
          aria-label={undoes(view, credentialNoun(provider, method))}
          onClick={undo}
        >
          Undo
        </Button>
      )}
      {opened && (
        <CardCredentialDialog
          // Its check belongs to one method.
          key={opened.method}
          client={client}
          provider={provider}
          method={opened.method}
          host={opened.host}
          onUse={(hold) => use(opened.method, hold)}
          onRemove={() => remove(opened.method)}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  )
}
