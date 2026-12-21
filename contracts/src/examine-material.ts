import type { ExamineFactsV1Dto, ExamineIdentityV2Dto, StageProposalDto } from './processing.ts'
import { examinePickEntry } from './records-proposed.ts'
import type { ValidationIssue } from './validation-issues.ts'

/** The stock facts that ask when doubtful; NOS signals never do. */
const ASKING_FACTS = ['quantity', 'packaging', 'date_code', 'condition'] as const

const FACT_NAMES = {
  quantity: 'quantity',
  packaging: 'packaging',
  date_code: 'date code',
  condition: 'condition',
  mpn: 'MPN',
  manufacturer: 'manufacturer',
} as const

function materialRequired(path: string, field: keyof typeof FACT_NAMES): ValidationIssue {
  return {
    path,
    rule: 'question_material_required',
    reason: `The ${FACT_NAMES[field]} is Low or undetermined: give question material with a prompt and free_text.`,
  }
}

function factIssues(facts: ExamineFactsV1Dto): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const field of ASKING_FACTS) {
    const fact = facts[field]
    if (!fact) {
      continue
    }
    const doubtful = 'determined' in fact || fact.confidence === 'low'
    if (doubtful && !fact.question) {
      issues.push(materialRequired(`/proposal/${field}/question`, field))
    }
  }
  return issues
}

function identityIssues(identity: ExamineIdentityV2Dto): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const field of ['mpn', 'manufacturer'] as const) {
    const pick = examinePickEntry(identity, field)
    const undetermined = identity.undetermined?.[field] !== undefined
    if (undetermined && pick) {
      issues.push({
        path: `/proposal/undetermined/${field}`,
        rule: 'undetermined_contradicted',
        reason: `The ${FACT_NAMES[field]} comes from a candidate or the maker and is also undetermined; give one or the other.`,
      })
      continue
    }
    const doubtful = undetermined || pick?.confidence === 'low'
    if (doubtful && !identity.questions?.[field]) {
      issues.push(materialRequired(`/proposal/questions/${field}`, field))
    }
  }
  return issues
}

/**
 * What a `/7` Examine record must fix before it is stored: question material for each field that
 * asks and is given at Low or undetermined, and no field both given and undetermined.
 */
export function examineRecordIssues(proposal: StageProposalDto): ValidationIssue[] {
  if (proposal.schema_version === 'examine-facts/1') {
    return factIssues(proposal)
  }
  if (proposal.schema_version === 'examine-identity/2') {
    return identityIssues(proposal)
  }
  return []
}
