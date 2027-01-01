import styled from 'styled-components'
import {
  AGENT_INSTRUCTION_STAGES,
  AGENT_SETTINGS_STAGES,
  type AgentInstructionStage,
  type AgentProviderId,
  type AgentSettingsStage,
} from '@invimport/contracts'
import { useAgentsPageDraft } from '#/context'
import { effortLabel, modelName, type CatalogViews } from '#/agents/model-catalog'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { ModelEffortRow } from './ModelEffortRow'
import { FieldMark, FieldProblem, problemAnchorId } from './FieldMark'
import { PROVIDER_LABEL, PROVIDERS, STAGE_LABEL } from './provider-form'
import { StepInstructions } from './StepInstructions'

function takesInstructions(stage: AgentSettingsStage): stage is AgentInstructionStage {
  return (AGENT_INSTRUCTION_STAGES as readonly string[]).includes(stage)
}

/**
 * Each step's provider, model and effort, or Default, in one searchable picker with Effort beside
 * it. A provider that is off stays listed, greyed, and a step set to it keeps its choice with a
 * warning. Examine, Research and Images also take their own instructions.
 */
export function StepModels({
  catalogs,
  onReadAgain,
}: {
  catalogs: CatalogViews
  onReadAgain: (provider: AgentProviderId) => void
}) {
  const { form, edited } = useAgentsPageDraft()
  const values = form.watch()
  const selectable = {
    claude: values.providers.claude.enabled,
    codex: values.providers.codex.enabled,
  }
  const defaultProvider = values.default_provider
  const defaults = defaultProvider ? values.providers[defaultProvider] : undefined
  const fallback =
    defaultProvider && defaults
      ? `Default · ${PROVIDER_LABEL[defaultProvider]} ${modelName(catalogs[defaultProvider], defaults.default_model)}`
      : 'Default · no provider on'
  const defaultEffort = {
    value: '' as const,
    label: defaults?.default_effort ? effortLabel(defaults.default_effort) : 'Default',
  }

  return (
    <Steps>
      {AGENT_SETTINGS_STAGES.map((stage) => {
        const choice = values.stages[stage]
        return (
          <Step key={stage} role="group" aria-label={STAGE_LABEL[stage]}>
            <ModelEffortRow
              label={STAGE_LABEL[stage]}
              effortLabel={`${STAGE_LABEL[stage]} effort`}
              providers={PROVIDERS}
              selectable={selectable}
              value={choice.provider ? { ...choice, provider: choice.provider } : null}
              fallback={fallback}
              defaultEffort={defaultEffort}
              catalogs={catalogs}
              runs={`New ${STAGE_LABEL[stage]} sessions`}
              onReadAgain={onReadAgain}
              onChange={(next) => {
                form.setValue(`stages.${stage}`, next ?? { provider: '', model: '' }, {
                  shouldDirty: true,
                })
                edited()
              }}
              note={
                <>
                  <FieldMark keys={[`stage_selections.${stage}`]} />
                  {choice.provider && !selectable[choice.provider] ? (
                    <Off
                      id={problemAnchorId(`stage_selections.${stage}`)}
                      tabIndex={-1}
                      role="status"
                    >
                      {PROVIDER_LABEL[choice.provider]} is off. Choose another model or turn{' '}
                      {PROVIDER_LABEL[choice.provider]} on.
                    </Off>
                  ) : (
                    <FieldProblem keys={[`stage_selections.${stage}`]} />
                  )}
                </>
              }
            />
            {takesInstructions(stage) && <StepInstructions stage={stage} />}
          </Step>
        )
      })}
    </Steps>
  )
}

const Steps = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[5]};
  width: 100%;
`

const Step = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[3]};
  min-width: 0;
`

const Off = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.warn};
`
