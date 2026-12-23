import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { AgentProviderId } from '@invimport/contracts'
import { Banner, HelpButton, SegmentedControl, SettingRow } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { size, space } from '#/theme/generated/tokens'
import type { ProviderStatusState } from '#/components/agents/useProviderStatus'
import type { ModelCatalogState } from '#/agents/useModelCatalog'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { AgentSubsection } from './AgentSubsection'
import { FieldMark, FieldProblem, problemAnchorId } from './FieldMark'
import { PROVIDER_LABEL, PROVIDERS } from './provider-form'
import { draftLists } from './draft-lists'
import { ProviderCard } from './ProviderCard'
import { Stack } from './Stack'
import { StepModels } from './StepModels'

function otherProvider(provider: AgentProviderId) {
  return provider === 'claude' ? 'codex' : 'claude'
}

/**
 * Providers and "Provider and model per step", with Sessions between the two. Nothing here flips
 * by itself: a provider turned off stays the default and stays chosen for its steps, each with a
 * warning, until the operator changes them.
 */
export function ProvidersAndSteps({
  status,
  catalog,
  credentials,
  sessions,
}: {
  /** Each provider's sign-in status from the agent VM, with Check again. */
  status: ProviderStatusState
  /** Each provider's model list, with a read on request. */
  catalog: ModelCatalogState
  /** Each provider card's credential button, with its dialog. */
  credentials: Record<AgentProviderId, ReactNode>
  /** The Sessions subsection, placed between Providers and the steps. */
  sessions: ReactNode
}) {
  const { form, edited, saved, expired } = useAgentsPageDraft()
  const values = form.watch()
  // Each list must be for the saved sign-in, or it decides nothing; the draft's changes go on top.
  const catalogs = draftLists(
    catalog.viewsFor({
      claude: saved.providers.claude.authentication,
      codex: saved.providers.codex.authentication,
    }),
    { values, saved, expired },
  )
  const chosen = values.default_provider
  const defaultOff = chosen !== '' && !values.providers[chosen].enabled

  return (
    <>
      <AgentSubsection
        id="providers"
        lead="Set up each provider on its own. Turn on the ones you want; steps can use either."
      >
        <Cards>
          {PROVIDERS.map((provider) => (
            <ProviderCard
              key={provider}
              provider={provider}
              status={status[provider]}
              keyStatus={status.keys[provider]}
              checking={status.checking[provider]}
              checkProblem={status.checkProblem(
                provider,
                values.providers[provider].authentication,
              )}
              onCheckAgain={() =>
                void status.checkAgain(provider, values.providers[provider].authentication)
              }
              credential={credentials[provider]}
              catalogs={catalogs}
              onReadAgain={(listed) => void catalog.refresh(listed)}
            />
          ))}
        </Cards>
        <FieldProblem keys={['providers']} />
        <DefaultProvider>
          <DefaultLabel>
            <b>Default provider</b>
            <HelpButton
              variant="info"
              label="About the default provider"
              explanation="Steps set to Default use this provider’s default model."
            />
          </DefaultLabel>
          <Stack>
            <SegmentedControl
              label="Default provider"
              options={PROVIDERS.map((provider) => ({
                id: provider,
                label: PROVIDER_LABEL[provider],
                disabled: !values.providers[provider].enabled,
              }))}
              value={chosen}
              onChange={(id) => {
                form.setValue('default_provider', id as AgentProviderId, { shouldDirty: true })
                edited()
              }}
            />
            <FieldMark keys={['default_provider']} />
            {defaultOff ? (
              <div id={problemAnchorId('default_provider')} tabIndex={-1} role="alert">
                <Banner tone="warn">
                  <b>{PROVIDER_LABEL[chosen]} is the default provider, but it’s off</b>
                  <br />
                  Turn {PROVIDER_LABEL[chosen]} on, or choose{' '}
                  {PROVIDER_LABEL[otherProvider(chosen)]}.
                </Banner>
              </div>
            ) : (
              <FieldProblem keys={['default_provider']} />
            )}
          </Stack>
        </DefaultProvider>
      </AgentSubsection>
      {sessions}
      <AgentSubsection
        id="models"
        lead="Mix providers: for example, Claude for Examine and Codex for Research. New sessions use these; running ones keep theirs."
      >
        <SettingsCard aria-label="Provider and model per step">
          <SettingRow
            label="Each step"
            help="Lists the exact models of every provider, with the effort levels each accepts. Default follows the default provider."
          >
            <StepModels
              catalogs={catalogs}
              onReadAgain={(provider) => void catalog.refresh(provider)}
            />
          </SettingRow>
        </SettingsCard>
      </AgentSubsection>
    </>
  )
}

const Cards = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[5]};
`

// A plain row under the cards: it chooses between them, so it is no card of its own.
const DefaultProvider = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${space[3]} ${space[7]};
  padding: ${space[1]} ${space[2]};
`

const DefaultLabel = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[2]};
  min-height: ${size.control};
`
