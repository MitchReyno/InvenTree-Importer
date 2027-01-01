import { SettingRow, Switch, type DisabledControlProps } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { AgentSubsection } from './AgentSubsection'
import { FieldMark } from './FieldMark'
import { Stack } from './Stack'

const HELP =
  'For sessions in the VM: whether they can read public pages. Provider web search stays on either way, so search queries go to the session’s provider.'
const NO_WEB =
  'This profile’s sessions have no web access, so these settings don’t apply. Their saved values are kept.'

const SWITCHES = [
  ['public_pages', 'Allow public web pages'],
  ['prefer_datasheets', 'Prefer manufacturer datasheets over distributor pages'],
] as const

type Props = {
  /** The readiness web state; `unavailable` disables both settings without changing them. */
  web: 'available' | 'unavailable' | undefined
}

/** Settings › Agents › Web research: public pages and the datasheet preference. */
export function WebResearchForm({ web }: Props) {
  const { form, edited } = useAgentsPageDraft()
  const values = form.watch('web')
  if (web === 'unavailable') {
    // Disabled, they show the draft's values; a change made before readiness answered still saves.
    const box = (label: string, checked: boolean, control: DisabledControlProps) => (
      <Switch key={label} label={label} checked={checked} onChange={() => {}} {...control} />
    )

    return (
      <AgentSubsection id="research">
        <SettingsCard aria-label="Web research">
          <SettingRow
            label="Web research"
            help={HELP}
            disabledReason={NO_WEB}
            disabledBadge="Not for this profile"
          >
            {({ disabled }) => (
              <Stack>
                {SWITCHES.map(([field, label]) => box(label, values[field], disabled))}
                <FieldMark keys={['web.public_pages', 'web.prefer_datasheets']} />
              </Stack>
            )}
          </SettingRow>
        </SettingsCard>
      </AgentSubsection>
    )
  }

  return (
    <AgentSubsection id="research">
      <SettingsCard aria-label="Web research">
        <SettingRow label="Web research" help={HELP}>
          <Stack>
            {SWITCHES.map(([field, label]) => (
              <Switch
                key={field}
                label={label}
                checked={values[field]}
                onChange={(checked) => {
                  form.setValue(`web.${field}`, checked, { shouldDirty: true })
                  edited()
                }}
              />
            ))}
            <FieldMark keys={['web.public_pages', 'web.prefer_datasheets']} />
          </Stack>
        </SettingRow>
      </SettingsCard>
    </AgentSubsection>
  )
}
