import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AgentSettingsDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import type { AgentSubsectionId } from '#/navigation/app-route'
import { useReportRefreshing, useRetainedPollInterval, useServerScope } from '#/context'
import { Banner, Button, DisplayOnly, ReadState, SettingRow } from '#/components/ui'
import { PauseAllAgents } from '#/components/agents/PauseAllAgents'
import { useProviderStatus } from '#/components/agents/useProviderStatus'
import { readReadinessAgain } from '#/agents/agent-readiness'
import { useModelCatalog } from '#/agents/useModelCatalog'
import { newestRevision } from './newest-revision'
import { SettingsSection } from './SettingsSection'
import { SettingsSkeleton } from './SettingsSkeleton'
import { AgentSubsection, scrollToSubsection } from './agents/AgentSubsection'
import { DescriptionsCard } from './agents/DescriptionsCard'
import { SlotMeter } from './agents/SlotMeter'
import { WebResearchForm } from './agents/WebResearchForm'
import { useReadiness } from '#/debug/useReadiness'
import { DescriptionStyleRow } from './agents/DescriptionStyleRow'
import { InstructionsForm } from './agents/InstructionsForm'
import { ProvidersAndSteps } from './agents/ProvidersAndSteps'
import { SessionsForm } from './agents/SessionsForm'
import { TagSuggestionsForm } from './agents/TagSuggestionsForm'
import { UnsureValuesForm } from './agents/UnsureValuesForm'
import { useRegionVisible } from './agents/useRegionVisible'
import { AgentsPage } from './agents/AgentsPage'
import { CardCredential } from './agents/CardCredential'
import type { ChangeKey } from './agents/page-draft'
import { PROVIDERS } from './agents/provider-form'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { sessionListKey } from '#/agents/session-list'
import { invalidateStartFreshReads } from '#/processing/start-fresh'
import { SETTINGS_VERIFY_MS, useSettingsStanding } from '#/processing/useSettingsCatchUp'

const DESCRIPTIONS_LEAD =
  'How agents write the free-text fields InvenTree shows. Existing records keep their text unless you change it in Review.'

/** Every session, for the list's totals; no page or filter narrows them. */
const ALL_SESSIONS = { filter: 'all' } as const

type Props = {
  client: ReturnType<typeof agentsClient>
  /** Reports unsaved changes, with how leaving asks about them. */
  onDirtyChange: (dirty: boolean, beforeLeave?: BeforeLeave) => void
  /** The subsection the route points at; the page scrolls to it and focuses its heading. */
  subsection?: AgentSubsectionId
  /** Whether the route was written by scrolling, so the page is already at that subsection. */
  routeFromScroll?: boolean
  /** Called just before the page scrolls itself to the route's subsection. */
  beforeScroll?: () => void
}

/** The agent VM's status isn't read for what the page may save; the server decides on Save. */
const PRESENCE_UNKNOWN = () => 'unknown' as const

/**
 * Settings › Agents: every setting that shapes agent behaviour, in subsections of one draft that
 * one Save sends. The providers' sign-in status is read here, so it is read each time the section
 * opens.
 */
export function AgentsSection({
  client,
  onDirtyChange,
  subsection,
  routeFromScroll = false,
  beforeScroll,
}: Props) {
  const scope = useServerScope()
  const poll = useRetainedPollInterval()
  // Shared with Processing; a save that changes a sign-in marks its list until it is read again.
  const catalog = useModelCatalog(client)
  const queryClient = useQueryClient()
  const settingsKey = serverQueryKey(scope, 'agent-settings')
  const [metered, setMetered] = useState(false)
  const settingsFresh = useFreshRead({
    queryKey: settingsKey,
    queryFn: () => client.settings(),
    // Another tab can save a new slot limit, which the meter shows.
    refetchInterval: metered ? SETTINGS_VERIFY_MS : false,
  })
  const settings = settingsFresh.query
  const settingsStanding = useSettingsStanding(settingsFresh)
  // Given the settings on screen, cached ones too, so it hands out no status older than them.
  const providerStatus = useProviderStatus(client, settings.data?.revision)
  // Forms open only once a read has succeeded this visit, never on cached settings after a
  // failed one; a later failed refresh keeps them, and their drafts, open.
  const [readThisVisit, setReadThisVisit] = useState(false)
  if (!readThisVisit && settingsFresh.commandsReady) {
    setReadThisVisit(true)
  }
  const loaded = readThisVisit && settings.data
  const ready = Boolean(loaded)
  // Until then, settings cached from an earlier visit show read-only.
  const cached = loaded ? undefined : settings.data
  const shown = loaded || cached
  const sessionsVisible = useRegionVisible('sessions', subsection, Boolean(shown))
  // Known only once the settings above are, which the region waits for.
  if (metered !== sessionsVisible) {
    setMetered(sessionsVisible)
  }
  const researchVisible = useRegionVisible('research', subsection, Boolean(shown))
  // Says whether this profile's sessions have web access; fetched only while Web research is visible.
  const readiness = useReadiness(researchVisible)
  // The session list's totals count every session, polled only while Sessions is visible.
  const sessionsFresh = useFreshRead({
    queryKey: sessionListKey(scope, ALL_SESSIONS),
    queryFn: () => client.sessions(ALL_SESSIONS),
    enabled: sessionsVisible,
    refetchInterval: sessionsVisible ? poll : false,
  })
  const sessions = sessionsFresh.query
  // Pause all sends no revision, so it waits for a list read started after the last live hint.
  const pauseReason = sessionsFresh.settledAfterHint
    ? undefined
    : (sessionsFresh.reason ?? 'Updating…')
  useReportRefreshing(settings.data !== undefined && settings.isFetching)
  const focused = useRef<AgentSubsectionId | undefined>(undefined)

  // Syncs the page with the route's location hash. Headings render before the settings load, so
  // the target exists on the first run; the ref keeps a refetch from moving focus again.
  useEffect(() => {
    if (!subsection) {
      // Back on the section itself: the next subsection link scrolls and focuses again.
      focused.current = undefined
      return
    }
    if (routeFromScroll) {
      // The operator scrolled here; the page is in place and focus stays where it is.
      focused.current = subsection
      return
    }
    // Loading the settings replaces the first subsections' headings; focus follows the new one
    // only when it was lost with the old, never taking it from where the operator moved it.
    const lost = document.activeElement === document.body
    if (focused.current === subsection && !lost) {
      return
    }
    beforeScroll?.()
    scrollToSubsection(subsection)
    focused.current = subsection
  }, [subsection, ready, routeFromScroll, beforeScroll])

  /**
   * Reads what a confirmed save changes: Start fresh's eligibility, whether agents can run, which
   * list each sign-in has, and the status of each provider whose credential it put in place or
   * removed.
   */
  function readAfterSave(changes: readonly ChangeKey[]) {
    invalidateStartFreshReads(queryClient, scope)
    void readReadinessAgain(queryClient, scope)
    const credentialChanged = PROVIDERS.filter((provider) =>
      changes.some((key) => key.startsWith(`credentials.${provider}.`)),
    )
    // A read sent before the save may still answer with a changed sign-in's old list as current.
    void catalog.signInsSaved(
      PROVIDERS.filter(
        (provider) =>
          credentialChanged.includes(provider) ||
          changes.includes(`providers.${provider}.authentication`),
      ),
    )
    providerStatus.credentialsSaved(credentialChanged)
  }

  /** Publishes settings a save or read confirmed, never over newer ones already known. */
  function publish(confirmed: AgentSettingsDto) {
    const known = queryClient.getQueryData<AgentSettingsDto>(settingsKey)
    if (newestRevision(confirmed, known) !== confirmed) {
      return
    }
    void queryClient.cancelQueries({ queryKey: settingsKey }).then(() => {
      const latest = queryClient.getQueryData<AgentSettingsDto>(settingsKey)
      if (newestRevision(confirmed, latest) === confirmed) {
        queryClient.setQueryData(settingsKey, confirmed)
      }
      // A published value proves nothing about what the server holds now; this read does.
      void queryClient.invalidateQueries({ queryKey: settingsKey })
    })
  }

  const unavailable = (settings.isError || settings.fetchStatus === 'paused') && (
    <div role="alert">
      <Banner tone="warn" action={<Button onClick={() => void settings.refetch()}>Retry</Button>}>
        Settings unavailable. Unsaved input is preserved.
      </Banner>
    </div>
  )
  const waiting = settings.isError ? null : <SettingsSkeleton />

  const sessionsSubsection = (limit: number) => (
    <SessionsForm
      slots={
        <SlotMeter
          list={sessions.data}
          standing={sessionsFresh.standing}
          limit={limit}
          limitStanding={settingsStanding}
        />
      }
      pause={
        <SettingRow
          label="Pause all agents"
          help="Paused batches keep their place and resume where they stopped."
        >
          <PauseAllAgents
            pauseAll={client.pauseAll}
            list={sessions.data}
            unavailableReason={pauseReason}
            readyNow={sessionsFresh.settledAfterHintNow}
          />
        </SettingRow>
      }
    />
  )

  const subsections = (saved: { session_concurrency: number }): ReactNode => (
    <>
      <ProvidersAndSteps
        status={providerStatus}
        catalog={catalog}
        credentials={{
          claude: <CardCredential client={client} provider="claude" host={providerStatus.noVm} />,
          codex: <CardCredential client={client} provider="codex" host={providerStatus.noVm} />,
        }}
        sessions={sessionsSubsection(saved.session_concurrency)}
      />
      <AgentSubsection id="instructions">
        <InstructionsForm />
      </AgentSubsection>
      <AgentSubsection id="descriptions" lead={DESCRIPTIONS_LEAD}>
        <DescriptionsCard style={<DescriptionStyleRow />} />
      </AgentSubsection>
      <UnsureValuesForm />
      <TagSuggestionsForm />
      <WebResearchForm web={readiness.data?.web} />
    </>
  )

  const body = shown ? (
    <AgentsPage
      client={client}
      loaded={shown}
      presence={PRESENCE_UNKNOWN}
      credentialStatus={{
        failed: providerStatus.readFailed,
        inPlace: (provider, method) => providerStatus.inPlace[provider][method],
      }}
      onRevisionKnown={providerStatus.settingsAt}
      publish={publish}
      onSaved={readAfterSave}
      knownRevision={providerStatus.knownRevision}
      onNewerSettings={() => void queryClient.invalidateQueries({ queryKey: settingsKey })}
      onDirtyChange={onDirtyChange}
    >
      {(page) => subsections(page.saved)}
    </AgentsPage>
  ) : (
    <>
      <AgentSubsection id="providers">
        {waiting && (
          <ReadState phase="empty" skeleton={waiting}>
            {null}
          </ReadState>
        )}
      </AgentSubsection>
      <AgentSubsection id="sessions">{waiting}</AgentSubsection>
      <AgentSubsection id="models">{waiting}</AgentSubsection>
      <AgentSubsection id="instructions">{waiting}</AgentSubsection>
      <AgentSubsection id="descriptions" lead={DESCRIPTIONS_LEAD}>
        <DescriptionsCard style={waiting} />
      </AgentSubsection>
      <AgentSubsection id="confidence">{waiting}</AgentSubsection>
      <AgentSubsection id="tags">{waiting}</AgentSubsection>
      <AgentSubsection id="research">{waiting}</AgentSubsection>
    </>
  )

  return (
    <SettingsSection
      title="Agents"
      lead="Everything that shapes how agents work, for every batch. A running turn finishes with the settings it started with."
      agent
    >
      {unavailable}
      {cached ? <DisplayOnly>{body}</DisplayOnly> : body}
    </SettingsSection>
  )
}
