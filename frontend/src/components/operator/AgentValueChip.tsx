import type { ConfidenceDto, RecordSourcesDto } from '@invimport/contracts'
import { ValueChip } from '#/components/ui'
import { sourcesCount, type KnownSources } from '#/operator/value-evidence'
import { ConflictList, SourceList } from './ValueSources'

type AgentValueChipProps = {
  known: KnownSources
  field: string
  value: string
  /** The step whose value the record shows. */
  step: string
  confidence: ConfidenceDto
  sources: RecordSourcesDto
  why?: string
  compact?: boolean
  onEdit?: () => void
}

/** An agent's value from its record: its level, and its sources summary with each source listed. */
export function AgentValueChip({
  known,
  field,
  value,
  step,
  confidence,
  sources,
  why,
  compact = false,
  onEdit,
}: AgentValueChipProps) {
  return (
    <ValueChip
      field={field}
      value={value}
      confidence={confidence}
      sources={sourcesCount(sources)}
      compact={compact}
      why={why}
      sourceList={<SourceList known={known} entries={sources.entries} />}
      conflicts={
        <ConflictList
          known={known}
          shown={{ value, step, entries: sources.entries }}
          others={sources.others}
        />
      }
      onEdit={onEdit}
    />
  )
}
