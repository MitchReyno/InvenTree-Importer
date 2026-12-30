import type { PoolClient } from 'pg'
import { existingPartChangeKey, supplierRef } from '#/execution/effects/existing-part-changes.ts'
import { manufacturerDatasheetKey } from '#/execution/effects/manufacturer-datasheets.ts'
import { isEffectsPlan, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-scope.ts'
import { sentTimes } from '#/execution/effects/effects-journal.service.ts'
import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { confirmationTimes } from '#/capture/reads.service.ts'
import type { CompanyChoice } from './existing-part-choices.ts'
import type { ManualMaterial } from './model.ts'
import { selectRoundNumbers } from './runs.repository.ts'

/** What a round of a lot was to change on its existing Part, as the plan of that round named it. */
export type PlannedKey =
  | { kind: 'parameter'; part: string; template: string; value: string }
  | { kind: 'company'; part: string; role: CompanyChoice['role']; company: string; number: string }
  | { kind: 'datasheet'; part: string; digest: string; versionId: string }
  | { kind: 'part_image'; part: string; versionId: string }

export interface Made {
  runId: string
  /** The round's number in its batch. */
  round: string
  /** The operator confirmed it again after the round made it, so it may be sent again. */
  confirmedSince: boolean
}

/** A datasheet a round put on a manufacturer part. Nothing in Records is confirmed for one. */
interface MakerDatasheet {
  kind: 'maker_datasheet'
  manufacturerPart: string
  digest: string
}

type MadeStep = (PlannedKey | MakerDatasheet) & { intentId: string }

/** What earlier rounds of one lot made of what it still confirms. */
export interface MadeByLot {
  parameter(part: string, template: string, value: string): Made | undefined
  company(part: string, choice: CompanyChoice): Made | undefined
  datasheet(part: string, digest: string): Made | undefined
  /** Whether a round put this file on the manufacturer part as its datasheet. */
  makerDatasheet(manufacturerPart: string, digest: string): boolean
}

export const NOTHING_MADE: MadeByLot = {
  parameter: () => undefined,
  company: () => undefined,
  datasheet: () => undefined,
  makerDatasheet: () => false,
}

/** The field a key writes, whatever the value: its lot confirms one value for it at a time. */
export function plannedField(key: PlannedKey) {
  switch (key.kind) {
    case 'parameter':
      return `${key.part}:${key.template}`
    case 'company':
      return `${key.part}:${key.role}`
    case 'datasheet':
    case 'part_image':
      return `${key.part}:${key.kind}`
  }
}

/** The changes a round's plan has for existing Parts, each with its step. */
export function plannedKeys(plan: EffectsPlan): { key: PlannedKey; operationKey: string }[] {
  const images = (plan.partImages ?? []).flatMap((image) =>
    image.part === null
      ? []
      : [
          {
            operationKey: partImageKey(image),
            key: {
              kind: 'part_image',
              part: image.part,
              versionId: image.version.versionId,
            } as const,
          },
        ],
  )
  const fills = (plan.gapsFills ?? []).map((fill) => ({
    operationKey: gapsFillKey(fill),
    key:
      fill.kind === 'datasheet'
        ? ({
            kind: 'datasheet',
            part: fill.part,
            digest: fill.version.blobDigest,
            versionId: fill.version.versionId,
          } as const)
        : ({
            kind: 'parameter',
            part: fill.part,
            template: fill.template,
            value: fill.value,
          } as const),
  }))
  const changes = (plan.existingPartChanges ?? []).map((change) => {
    const operationKey = existingPartChangeKey(change)
    const { part } = change
    switch (change.kind) {
      case 'parameter_change': {
        const { template, value } = change
        return { operationKey, key: { kind: 'parameter', part, template, value } as const }
      }
      case 'add_manufacturer_part': {
        const company = 'pk' in change.company ? change.company.pk : change.company.draftId
        const key = {
          kind: 'company',
          part,
          role: 'manufacturer',
          company,
          number: change.mpn,
        } as const
        return { operationKey, key }
      }
      case 'add_supplier_part': {
        const supplier = supplierRef(change)
        const company = 'pk' in supplier ? supplier.pk : supplier.draftId
        const number = change.sku
        return {
          operationKey,
          key: { kind: 'company', part, role: 'supplier', company, number } as const,
        }
      }
    }
  })
  return [...images, ...fills, ...changes]
}

function makerDatasheets(plan: EffectsPlan, states: readonly SupportedState[]) {
  return (plan.manufacturerDatasheets ?? []).flatMap((item) => {
    const { manufacturerPart: target, document, version } = item
    const manufacturerPart =
      'pk' in target
        ? target.pk
        : states.find((state) => state.operationKey === target.operationKey)?.remotePks[0]
    if (document !== 'datasheet' || !manufacturerPart) {
      return []
    }
    const key = {
      kind: 'maker_datasheet',
      manufacturerPart,
      digest: version.blobDigest,
    } as const
    return [{ operationKey: manufacturerDatasheetKey(item), key }]
  })
}

function madeSteps(plan: EffectsPlan, states: readonly SupportedState[]): MadeStep[] {
  return [...plannedKeys(plan), ...makerDatasheets(plan, states)].flatMap(
    ({ key, operationKey }) => {
      const state = states.find((item) => item.operationKey === operationKey)
      if (!state?.createIntentId) {
        return []
      }
      // A kept file is there, though its comment may no longer say it is a datasheet.
      const kept = key.kind === 'maker_datasheet' && state.conflict === 'record_kept_as_found'
      return kept || (state.certainty === 'confirmed' && !state.conflict)
        ? [{ ...key, intentId: state.createIntentId }]
        : []
    },
  )
}

/**
 * What earlier rounds of each lot made of its confirmed changes to an existing Part, worked out
 * from those rounds' own steps. Whether InvenTree still has it is for the reads of what it has now.
 */
export async function madeByEarlierRounds(
  client: PoolClient,
  targetId: string,
  batchId: string,
  { effects }: Pick<ManualMaterial, 'effects'>,
  claims: ClaimsReader = claimsReader(client),
): Promise<(lotId: string) => MadeByLot> {
  const chains = await claims.lots(
    targetId,
    effects.map((effect) => effect.contribution_key),
  )
  const made = new Map<string, (MadeStep & { runId: string })[]>()
  for (const effect of effects) {
    const rounds = chains.get(effect.contribution_key)?.claims ?? []
    const steps = rounds.flatMap(({ plan, states, runId }) =>
      isEffectsPlan(plan) ? madeSteps(plan, states).map((step) => ({ ...step, runId })) : [],
    )
    if (steps.length) {
      made.set(effect.lot_id, steps)
    }
  }
  const steps = [...made.values()].flat()
  if (!steps.length) {
    return () => NOTHING_MADE
  }
  const rounds = await selectRoundNumbers(client, [...new Set(steps.map(({ runId }) => runId))])
  const sent = await sentTimes(
    client,
    steps.map(({ intentId }) => intentId),
  )
  const confirmed = await confirmationTimes(client, batchId, [...made.keys()])

  return (lotId) => {
    /** The last round that made it, against the lot's latest confirmation of the same field. */
    const find = (matches: (step: MadeStep) => boolean, field: string): Made | undefined => {
      const step = made.get(lotId)?.findLast(matches)
      if (!step) {
        return undefined
      }
      const [at, sentAt] = [confirmed.get(`${lotId}:${field}`), sent.get(step.intentId)]
      return {
        runId: step.runId,
        round: rounds.find((row) => row.run_id === step.runId)?.round_number ?? '',
        confirmedSince: at !== undefined && sentAt !== undefined && at > sentAt,
      }
    }

    return {
      parameter: (part, template, value) =>
        find(
          (step) =>
            step.kind === 'parameter' &&
            step.part === part &&
            step.template === template &&
            step.value === value,
          `${part}:${template}`,
        ),
      company: (part, { role, company, number }) => {
        const chosen = 'pk' in company ? company.pk : company.draft_id
        return find(
          (step) =>
            step.kind === 'company' &&
            step.part === part &&
            step.role === role &&
            step.company === chosen &&
            step.number === number,
          `${part}:${role}`,
        )
      },
      datasheet: (part, digest) =>
        find(
          (step) => step.kind === 'datasheet' && step.part === part && step.digest === digest,
          `${part}:datasheet`,
        ),
      makerDatasheet: (manufacturerPart, digest) =>
        Boolean(
          made
            .get(lotId)
            ?.some(
              (step) =>
                step.kind === 'maker_datasheet' &&
                step.manufacturerPart === manufacturerPart &&
                step.digest === digest,
            ),
        ),
    }
  }
}
