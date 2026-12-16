import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { AgentProviderId } from '@invimport/contracts'
import {
  Button,
  EventTime,
  HelpButton,
  Pill,
  RelativeTime,
  SegmentedControl,
  Switch,
  useMinute,
  VisuallyHidden,
} from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { checkFailed } from '#/components/agents/provider-status'
import type { KeyCardStatus, ProviderCardStatus } from '#/components/agents/useProviderStatus'
import { catalogLine, type CatalogViews, type ProviderCatalogView } from '#/agents/model-catalog'
import { ModelEffortRow } from './ModelEffortRow'
import { FieldMark, FieldProblem } from './FieldMark'
import { PROVIDER_LABEL } from './provider-form'
import { SignInHelp } from './SignInHelp'

const AUTHENTICATION = [
  { id: 'subscription', label: 'Subscription' },
  { id: 'api_key', label: 'API key' },
]

type Authentication = 'api_key' | 'subscription'

type Props = {
  provider: AgentProviderId
  /** Its subscription sign-in, read from the agent VM. */
  status: ProviderCardStatus
  /** Its API key in use, read from the agent VM. */
  keyStatus: KeyCardStatus
  /** Check again is running. */
  checking: boolean
  /** The last Check again of this provider couldn't be carried out. */
  checkRefused: boolean
  /** Checks the sign-in method the card shows. */
  onCheckAgain: (authentication: Authentication) => void
  /** The button that opens its subscription sign-in dialog. */
  credential: ReactNode
  /** Each provider's model list; this card's picker lists its own. */
  catalogs: CatalogViews
  /** Try again, inside its list after a failed read. */
  onRetry: (provider: AgentProviderId) => void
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
  checkRefused,
  onCheckAgain,
  credential,
  catalogs,
  onRetry,
}: Props) {
  const { form, edited } = useAgentsPageDraft()
  const { setValue } = form
  const settings = form.watch(`providers.${provider}`)
  const label = PROVIDER_LABEL[provider]
  const statusId = `${provider}-card-status`
  const clock = useMinute()
  const byKey = settings.authentication === 'api_key'
  const pill = byKey ? keyStatus.pill : status.pill
  const failed = checkFailed(pill)
  const list = catalogs[provider]

  return (
    <Card role="group" aria-label={label} aria-describedby={statusId}>
      <Head>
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
      <Row>
        <RowLabel>Sign-in</RowLabel>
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
        <HelpButton
          label={`About ${label}’s sign-in`}
          explanation={
            byKey
              ? `${label} sessions sign in with an API key.`
              : `${label} sessions sign in with your subscription.`
          }
          detail={
            <>
              <SignInHelp provider={provider} authentication={settings.authentication} />
              <SignInTimes
                savedAt={byKey ? keyStatus.savedAt : status.savedAt}
                checkedAt={byKey ? keyStatus.checkedAt : status.checkedAt}
              />
            </>
          }
        />
        <FieldMark keys={[`providers.${provider}.authentication`]} />
      </Row>
      <CredentialRow role="group" aria-label={`${label} credential`}>
        {!byKey && credential}
        {failed && (
          <Button
            size="sm"
            variant="link"
            disabled={checking}
            onClick={() => onCheckAgain(settings.authentication)}
          >
            Check again
          </Button>
        )}
        <Notes>
          {!byKey && status.refreshing && <Note>Checking…</Note>}
          {failed && checkRefused && <Warning>Couldn’t check just now</Warning>}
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
          <FieldProblem
            keys={[`credentials.${provider}.subscription`, `credentials.${provider}.api_key`]}
          />
        </Notes>
      </CredentialRow>
      <Model role="group" aria-labelledby={`${provider}-model-label`}>
        <ModelHead>
          <RowLabel id={`${provider}-model-label`}>Default model and effort</RowLabel>
          <HelpButton
            label={`About ${label}’s model list`}
            explanation={catalogLine(list, clock)}
          />
          <ListWarning list={list} />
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
          onRetry={onRetry}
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
    </Card>
  )
}

/** When the credential the card shows was saved and last checked, where the VM said. */
function SignInTimes({ savedAt, checkedAt }: { savedAt: string | null; checkedAt: string | null }) {
  const clock = useMinute()
  if (!savedAt && !checkedAt) {
    return null
  }

  // The VM's clock, or a minute tick still due, can put a check after the page's clock; it
  // reads as just now rather than in the future.
  const checked = checkedAt ? Date.parse(checkedAt) : Number.NaN
  const now = Number.isNaN(checked) ? clock : Math.max(clock, checked)

  return (
    <Times>
      {savedAt && (
        <span>
          Saved <EventTime at={savedAt} />
        </span>
      )}
      {checkedAt && (
        <span>
          Checked <RelativeTime at={checkedAt} now={now} />
        </span>
      )}
    </Times>
  )
}

/** Says in view that the model list may not be the current sign-in's; the rest is in its help. */
function ListWarning({ list }: { list: ProviderCatalogView }) {
  if (list.state === 'stale_sign_in') {
    return <Warning>List from an earlier sign-in</Warning>
  }
  if (list.state === 'failed') {
    return <Warning>Couldn’t read the list just now</Warning>
  }
  return null
}

const Card = styled.div`
  display: flex;
  flex: 1 1 280px;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[4]};
  min-width: 0;
  padding: ${space[6]};
  border: 1px solid ${color.lineStrong};
  border-radius: ${radius.btn};
  background: ${color.surface};
`

// One line in every state: a pill too long for a narrow card is cut short, never wrapped.
const Head = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  width: 100%;
  min-height: ${size.control};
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

// A row is as tall with nothing in it as with a control, so a card's height doesn't follow its
// state.
const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  width: 100%;
  min-height: ${size.touch};
`

// Its notes wrap beside the button, within the row's own height for up to two lines.
const CredentialRow = styled(Row)`
  flex-wrap: nowrap;
`

const Notes = styled.div`
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  column-gap: ${space[4]};
  min-width: 0;
  line-height: 1.3;
`

const RowLabel = styled.span`
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.label.weight};
`

const Model = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  width: 100%;
  max-width: 440px;
`

const ModelHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`

const Note = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Warning = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.warn};
`

const Times = styled.p`
  display: flex;
  flex-direction: column;
  margin: ${space[2]} 0 0;
`
