import { strictJson } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { lockBatchMediaInputs } from '#/media/locked-inputs.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { reservedMediaFor, reserveProcessingMedia } from '#/processing/media.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { createSessionAttempt, prepareSessionAttempt } from './session-attempts.service.ts'

useSystemClock()

const LOT = LOTS[0]!
const LEAD = { id: testId('2', 9), subject_id: null, stage: 'examine' as const }
const RESEARCH = { id: LOT.job, subject_id: LOT.lot, stage: 'research' as const }
const STAGE_INPUT = 'bench-intake-input/7' as const

/** One transaction holding the batch and its photos, as every caller has them. */
async function world() {
  const fake = fakeLotClaim()
  const client = await fake.pool.connect()
  await prepareMediaTransaction(client)
  const { snapshot } = await captureInTransaction(client, fake.config, BATCH)
  // The lead may read the whole batch's media, and a lot's session its lot's
  const media = await lockBatchMediaInputs(client, fake.config, BATCH)
  const lotMedia = reservedMediaFor(
    await reserveProcessingMedia(client, fake.config, snapshot, [LOT.lot]),
    LOT.lot,
  )
  type Prepare = Parameters<typeof prepareSessionAttempt>
  const prepare = async (
    job: Prepare[4],
    options: Prepare[6] = {},
    config: Partial<ProcessingConfig> = {},
  ) => {
    const used = { ...fake.config, ...config }
    const profile = used.profileId as Prepare[2]
    const input = await prepareSessionAttempt(
      client,
      used,
      profile,
      snapshot,
      job,
      job.subject_id ? lotMedia : media,
      options,
    )
    return { input, manifest: decodeSessionInput(input.bytes, input.digest) }
  }
  const refusal = (...args: Parameters<typeof prepare>) =>
    prepare(...args).then(
      () => 'sealed',
      (error: { code?: string }) => error.code,
    )
  return { ...fake, client, media, prepare, refusal, snapshot }
}

describe('session-attempts.service', () => {
  describe('sealing an input', () => {
    test('the lead’s covers the batch, and a lot’s its lot and what it starts from', async () => {
      const { examine, prepare } = await world()
      const pinned = testId('7', 1)
      examine(LOT.lot, pinned)

      const lead = await prepare(LEAD, { inputVersion: STAGE_INPUT })
      const lot = await prepare(RESEARCH, {
        inputVersion: STAGE_INPUT,
        pinnedProposalIds: [pinned],
      })

      assert.isNull(lead.manifest.subject)
      assert.strictEqual(lead.manifest.schema_version, STAGE_INPUT)
      assert.strictEqual(lot.manifest.subject!.id, LOT.lot)
      assert.deepEqual(lot.manifest.pinned_proposal_ids, [pinned])
    })

    test('a claimed lot has the step instructions it was queued with, or none', async () => {
      const { prepare, state } = await world()
      state.instructions = { research: 'Saved since.' }
      const sealedWith = async (options: object) => {
        const { manifest } = await prepare(RESEARCH, { inputVersion: STAGE_INPUT, ...options })
        return manifest.stage_instructions
      }

      assert.strictEqual(
        await sealedWith({ queuedStep: { text: 'As it was queued.' } }),
        'As it was queued.',
      )
      assert.isUndefined(await sealedWith({ queuedStep: { text: null } }))
      assert.strictEqual(await sealedWith({}), 'Saved since.')
    })

    test('is refused for a stage, profile or provider that cannot run it', async () => {
      const { refusal, state } = await world()
      const seal = { inputVersion: STAGE_INPUT }

      assert.strictEqual(await refusal(RESEARCH, seal), 'sealed')
      for (const job of [
        { ...RESEARCH, subject_id: null },
        { ...RESEARCH, stage: 'examine' as const },
      ]) {
        assert.strictEqual(await refusal(job, seal), 'unsupported_processing_stage')
      }
      assert.strictEqual(await refusal(RESEARCH), 'unsupported_processing_profile')
      assert.strictEqual(
        await refusal(RESEARCH, seal, { profileId: 'native-agent/2' }),
        'unsupported_processing_profile',
      )
      assert.strictEqual(
        await refusal(RESEARCH, seal, { channelSecret: '' }),
        'processing_channel_unconfigured',
      )
      state.provider = false
      assert.strictEqual(await refusal(RESEARCH, seal), 'agent_settings_required')
    })

    test('the synthetic session needs no provider', async () => {
      const { prepare, state } = await world()
      state.provider = false

      const { manifest } = await prepare(
        LEAD,
        { inputVersion: STAGE_INPUT },
        { profileId: 'synthetic-session/1' },
      )

      assert.strictEqual(manifest.profile_id, 'synthetic-session/1')
    })
  })

  test('an attempt is one input, command and session, each naming the others', async () => {
    const { client, config, find, media, snapshot, tables } = await world()

    const { attemptId, commandId, inputId } = await createSessionAttempt(
      client,
      config,
      'shared-vm-agent/4',
      snapshot,
      LEAD,
      '1',
      media,
      null,
      { inputVersion: STAGE_INPUT },
    )

    const [input] = find('processing_input', { id: inputId })
    const [command] = find('command', { id: commandId })
    assert.deepInclude(strictJson(String(command!.payload_bytes)), {
      job_id: LEAD.id,
      attempt_id: attemptId,
      input_id: inputId,
      input_sha256: (input!.manifest_digest as Buffer).toString('hex'),
      command_id: commandId,
    } as object)
    assert.deepInclude(command, { workflow_id: `processing:${attemptId}`, kind: 'process' })
    assert.deepInclude(find('processing_attempt', { id: attemptId })[0], {
      command_id: commandId,
      input_id: inputId,
      state: 'queued',
    })
    assert.strictEqual(find('agent_session', { attempt_id: attemptId })[0]!.session_state, 'queued')
    assert.deepEqual(
      tables.outbox!.map(({ command_id }) => command_id),
      [commandId],
    )
  })

  test('an attempt that cannot be sealed leaves nothing behind', async () => {
    const { client, config, media, snapshot, tables } = await world()
    const before = tables.processing_input!.length

    await expect(
      createSessionAttempt(
        client,
        { ...config, channelSecret: '' },
        'shared-vm-agent/4',
        snapshot,
        LEAD,
        '1',
        media,
        null,
        { inputVersion: STAGE_INPUT },
      ),
    ).rejects.toMatchObject({ code: 'processing_channel_unconfigured', statusCode: 503 })
    assert.lengthOf(tables.processing_input!, before)
    assert.deepEqual(tables.command, [])
  })
})
