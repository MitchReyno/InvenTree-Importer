import { useEffect, useRef, type ReactNode } from 'react'
import styled from 'styled-components'
import type { AgentProviderId } from '@invimport/contracts'
import {
  Button,
  EventTime,
  HelpButton,
  media,
  Pill,
  SegmentedControl,
  Switch,
  useMinute,
  VisuallyHidden,
} from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { color, radius, size, space, type, typeVar } from '#/theme/generated/tokens'
import { NOT_CHECKED, READ_NOT_STARTED } from '#/components/agents/credential-failure'
import { checkFailed } from '#/components/agents/provider-status'
import type { KeyCardStatus, ProviderCardStatus } from '#/components/agents/useProviderStatus'
import {
  catalogLine,
  listRead,
  type CatalogViews,
  type ProviderCatalogView,
} from '#/agents/model-catalog'
import { ModelEffortRow } from './ModelEffortRow'
import { FieldMark, FieldProblem } from './FieldMark'
import { credentialNoun } from './page-draft'
import { PROVIDER_LABEL } from './provider-form'
import { SignInFacts } from './SignInFacts'

const AUTHENTICATION = [
  { id: 'subscription', label: 'Subscription' },
  { id: 'api_key', label: 'API key' },
]

type Authentication = 'api_key' | 'subscription'

/** Said in view when the model list may not be the current sign-in's; the rest is in its help. */
const LIST_WARNING: Partial<Record<ProviderCatalogView['state'], string>> = {
  stale_sign_in: 'List from an earlier sign-in',
  failed: 'Couldn’t read the list just now',
}

type Props = {
  provider: AgentProviderId
  /** Its subscription sign-in, read from the agent VM. */
  status: ProviderCardStatus
  /** Its API key in use, read from the agent VM. */
  keyStatus: KeyCardStatus
  /** Check again is running. */
  checking: boolean
  /** Why the last Check again of the credential shown didn't run. */
  checkProblem: string | null
  onCheckAgain: () => void
  /** The credential button of the sign-in method the card shows, with its dialog. */
  credential: ReactNode
  /** Each provider's model list; this card's picker lists its own. */
  catalogs: CatalogViews
  /** Try again, inside its list after a failed read. */
  onReadAgain: (provider: AgentProviderId) => void
}

/**
 * One provider, set up on its own, in four rows that every state keeps: the header with its
 * status and On switch, the sign-in method, that method's credential, and the default model and
 * effort. The pill and the credential row follow the method the card shows. Detail sits behind the
 * help buttons; a warning stays in view on a row the card already has. Its switch changes nothing
 * else.
 */
export function ProviderCard({
  provider,
  status,
  keyStatus,
  checking,
  checkProblem,
  onCheckAgain,
  credential,
  catalogs,
  onReadAgain,
}: Props) {
  const { form, edited, credential: credentialNow } = useAgentsPageDraft()
  const { setValue } = form
  const settings = form.watch(`providers.${provider}`)
  const { pending, hold, unconfirmed } = credentialNow(provider, settings.authentication)
  const noun = credentialNoun(provider, settings.authentication)
  const label = PROVIDER_LABEL[provider]
  const statusId = `${provider}-card-status`
  const clock = useMinute()
  const byKey = settings.authentication === 'api_key'
  const pill = byKey ? keyStatus.pill : status.pill
  const failed = checkFailed(pill)
  const card = useRef<HTMLDivElement>(null)
  const checkHeld = useRef(false)
  const helpLabel = `About ${label}’s sign-in`

  // Check again goes when its check stops failing. Focus it held moves to the sign-in help, which
  // says the new status, so a keyboard keeps its place in the card.
  useEffect(() => {
    if (failed || !checkHeld.current) {
      return
    }
    checkHeld.current = false
    card.current?.querySelector<HTMLElement>(`button[aria-label="${helpLabel}"]`)?.focus()
  }, [failed, helpLabel])
  const list = catalogs[provider]
  // TODO(#1321): a refusal hides the list's own warning.
  const listWarning = list.refused ? READ_NOT_STARTED : LIST_WARNING[list.state]
  const read = listRead(list)

  return (
    <Card ref={card} role="group" aria-label={label} aria-describedby={statusId}>
      <Head $off={!settings.enabled}>
        <Status>
          <b>{label}</b>
          <StatusPill id={statusId} title={pill.word}>
            <Pill tone={pill.tone} glyph={pill.glyph}>
              {pill.word}
            </Pill>
          </StatusPill>
        </Status>
        <Name>
          <FieldMark keys={[`providers.${provider}.enabled`]} />
          <Switch
            label="On"
            checked={settings.enabled}
            onChange={(enabled) => {
              setValue(`providers.${provider}.enabled`, enabled, { shouldDirty: true })
              edited()
            }}
          />
        </Name>
      </Head>
      {/* Always present, so the sign-in check's progress and outcome are announced as they change. */}
      <VisuallyHidden role="status">{byKey ? '' : status.announcement}</VisuallyHidden>
      {/* A refusal's own regions, so neither repeats the other. A step's open list reads here too. */}
      <VisuallyHidden role="status">{checkProblem && `${label}: ${checkProblem}`}</VisuallyHidden>
      <VisuallyHidden role="status">{list.refused && `${label}: ${list.refused}`}</VisuallyHidden>
      <Body>
        <Field>
          <LabelRow>
            <FieldLabel>Sign-in</FieldLabel>
            <FieldMark keys={[`providers.${provider}.authentication`]} />
          </LabelRow>
          <SegmentedControl
            label={`${label} sign-in`}
            options={AUTHENTICATION}
            value={settings.authentication}
            onChange={(id) => {
              setValue(`providers.${provider}.authentication`, id as Authentication, {
                shouldDirty: true,
              })
              edited()
            }}
          />
        </Field>
        <CredentialRow role="group" aria-label={`${label} credential`}>
          <Actions>
            {credential}
            <HelpButton
              variant="info"
              label={helpLabel}
              explanation={
                byKey
                  ? `${label} sessions sign in with an API key.`
                  : `${label} sessions sign in with your subscription.`
              }
              detail={
                <>
                  {unconfirmed && (
                    <p>
                      This change was sent with a save that isn’t confirmed yet. It may already be
                      in use.
                    </p>
                  )}
                  {!unconfirmed && pending === 'replace' && hold && (
                    <p>
                      A new {noun}, checked <EventTime at={hold.checked_at} />, replaces what is in
                      place when you save the page. Until then sessions keep using the current one.
                    </p>
                  )}
                  {!unconfirmed && pending === 'add' && hold && (
                    <p>
                      A new {noun}, checked <EventTime at={hold.checked_at} />, is put in use when
                      you save the page.
                    </p>
                  )}
                  {!unconfirmed && pending === 'remove' && (
                    <p>
                      {noun === 'sign-in'
                        ? 'Codex signs out when you save the page. Until then sessions keep using the current sign-in.'
                        : `The ${noun} is removed when you save the page. Until then sessions keep using it.`}
                    </p>
                  )}
                  <SignInFacts
                    status={pill.word}
                    savedAt={byKey ? keyStatus.savedAt : status.savedAt}
                    checkedAt={byKey ? keyStatus.checkedAt : status.checkedAt}
                    refusedAt={byKey ? keyStatus.refusedAt : null}
                    failedAt={byKey ? null : status.failedAt}
                    checkProblem={checkProblem}
                  />
                </>
              }
            />
            {failed && (
              <Button
                size="sm"
                variant="link"
                // Not `disabled`: a browser blurs a focused button it disables, and the focus is
                // needed for the hand-off when the button goes.
                aria-disabled={checking}
                onClick={() => {
                  if (!checking) {
                    onCheckAgain()
                  }
                }}
                onFocus={() => {
                  checkHeld.current = true
                }}
                onBlur={() => {
                  checkHeld.current = false
                }}
              >
                Check again
              </Button>
            )}
          </Actions>
          <Notes>
            {/* First, so a save's refusal is never the note a narrow card cuts. */}
            <FieldProblem
              keys={[`credentials.${provider}.subscription`, `credentials.${provider}.api_key`]}
            />
            {checkProblem && <Warning>{NOT_CHECKED}</Warning>}
            {hold && (
              <Note>
                {unconfirmed ? `New ${noun} · save not confirmed` : `New ${noun} · unsaved`}
              </Note>
            )}
            {pending === 'remove' && unconfirmed && (
              <Note>
                {noun === 'sign-in'
                  ? 'Sign-out · save not confirmed'
                  : 'Removal · save not confirmed'}
              </Note>
            )}
            {pending === 'remove' && !unconfirmed && (
              <Note>{noun === 'sign-in' ? 'Signs out on save' : 'Removed on save'}</Note>
            )}
            {!byKey && status.refreshing && <Note>Checking…</Note>}
            {byKey && keyStatus.refusedAt && (
              <Warning>
                Refused · <EventTime at={keyStatus.refusedAt} />
              </Warning>
            )}
            {!byKey && status.failedAt && (
              <Warning>
                Session sign-in failed · <EventTime at={status.failedAt} />
              </Warning>
            )}
          </Notes>
        </CredentialRow>
        <Model role="group" aria-labelledby={`${provider}-model-label`}>
          <ModelHead>
            <FieldLabel id={`${provider}-model-label`}>Default model and effort</FieldLabel>
            <HelpButton
              variant="info"
              label={`About ${label}’s model list`}
              explanation={catalogLine(list, clock)}
              tone={read.warn ? 'warn' : undefined}
              detail={
                read.offered && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      busy={read.busy}
                      // Focusable while it reads, so the open help keeps its keyboard focus.
                      aria-disabled={read.busy || undefined}
                      onClick={() => onReadAgain(provider)}
                    >
                      {read.busy ? 'Reading…' : read.name}
                    </Button>
                    {list.refused && <p>{list.refused}</p>}
                  </>
                )
              }
            />
            {listWarning && <ListWarning title={listWarning}>{listWarning}</ListWarning>}
          </ModelHead>
          <ModelEffortRow
            label="Default model"
            labelHidden
            effortLabel="Default effort"
            providers={[provider]}
            // A provider's own default model can be chosen before it is turned on.
            selectable={{ claude: true, codex: true }}
            value={
              settings.default_model
                ? { provider, model: settings.default_model, effort: settings.default_effort }
                : null
            }
            catalogs={catalogs}
            runs={`New sessions on ${label}’s default model`}
            onReadAgain={onReadAgain}
            onChange={(next) => {
              if (!next) {
                return
              }
              setValue(`providers.${provider}.default_model`, next.model, { shouldDirty: true })
              setValue(`providers.${provider}.default_effort`, next.effort, { shouldDirty: true })
              edited()
            }}
            note={
              <>
                <FieldMark
                  keys={[
                    `providers.${provider}.default_model`,
                    `providers.${provider}.default_effort`,
                  ]}
                />
                <FieldProblem keys={[`providers.${provider}.default_model`]} />
              </>
            }
          />
        </Model>
      </Body>
    </Card>
  )
}

const Card = styled.div`
  display: flex;
  flex: 1 1 280px;
  flex-direction: column;
  min-width: 0;
  /* No overflow clip: an open model list reaches past the card. */
  border: 1px solid ${color.lineStrong};
  border-radius: ${radius.btn};
  background: ${color.surface};
`

// One line in every state: a pill too long for a narrow card is cut short, never wrapped. A
// provider that is off has a darker strip and a muted name.
const Head = styled.div<{ $off: boolean }>`
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  box-sizing: border-box;
  height: 52px;
  padding: 0 ${space[6]};
  border-bottom: 1px solid;
  border-bottom-color: ${color.line};
  /* The strip's ground follows the card's corners, inside its 1px border. */
  border-radius: calc(${radius.btn} - 1px) calc(${radius.btn} - 1px) 0 0;
  background-color: ${({ $off }) => ($off ? color.surface2 : 'transparent')};
  b {
    color: ${({ $off }) => ($off ? color.muted : 'inherit')};
  }
`

const Body = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[5]};
  padding: ${space[5]} ${space[6]};
`

// A label above its control.
const Field = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[2]};
  width: 100%;
`

const LabelRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[2]};
  min-height: 28px;
`

const FieldLabel = styled.span`
  ${type.label}
  color: ${color.muted};
`

const Name = styled.div`
  display: flex;
  flex: none;
  align-items: center;
  gap: ${space[4]};
`

const Status = styled(Name)`
  flex: 1;
  min-width: 0;
`

const StatusPill = styled.span`
  display: flex;
  min-width: 0;
  overflow: hidden;
  border-radius: ${radius.pill};
`

// Two lines of fixed height: the buttons, then the notes across the card's whole width, so no
// button can crowd a note out.
const CredentialRow = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[1]};
  width: 100%;
`

// As tall with no button as with one. A button's label never wraps.
const Actions = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[4]};
  min-height: ${size.control};
  button {
    flex: none;
    white-space: nowrap;
  }
  /* A button is touch-sized on a compact screen, and the line with it. */
  ${media.compact} {
    min-height: ${size.touch};
  }
`

// One line, present in every state. A note past its end is cut; the sign-in help says it in full.
const Notes = styled.div`
  height: 1.3em;
  overflow: hidden;
  font-size: ${typeVar.small.size};
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
  > * + * {
    margin-left: ${space[4]};
  }
`

const Model = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[1]};
  width: 100%;
  max-width: 440px;
`

// The label and its help button keep their width; a warning beside them takes what is left.
const ModelHead = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  width: 100%;
  > :not(:last-child),
  > :only-child {
    flex: none;
    white-space: nowrap;
  }
`

const Note = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Warning = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.warn};
`

// One line beside the heading at every width, cut short on a narrow card.
const ListWarning = styled(Warning)`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`
