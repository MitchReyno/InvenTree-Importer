import { SettingRow, Switch } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { AgentSubsection } from './AgentSubsection'
import { FieldMark } from './FieldMark'
import { Stack } from './Stack'

/** Settings › Agents › Tag suggestions: whether new batches start with Auto tags on. */
export function TagSuggestionsForm() {
  const { form, edited } = useAgentsPageDraft()

  return (
    <AgentSubsection id="tags">
      <SettingsCard aria-label="Tag suggestions">
        <SettingRow
          label="Suggest tags automatically"
          help="New batches start with Auto tags on. Each batch can turn it off in Capture › Batch settings."
        >
          <Stack>
            <Switch
              label="Suggest tags for new batches"
              checked={form.watch('auto_tags_default')}
              onChange={(checked) => {
                form.setValue('auto_tags_default', checked, { shouldDirty: true })
                edited()
              }}
            />
            <FieldMark keys={['auto_tags_default']} />
          </Stack>
        </SettingRow>
      </SettingsCard>
    </AgentSubsection>
  )
}
