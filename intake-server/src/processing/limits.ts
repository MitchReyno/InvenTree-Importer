// One public Processing snapshot, which carries every retained result's value for the batch.
export const MAX_PROCESSING_SNAPSHOT_BYTES = 512 * 1024

// One batch's field questions. Their content comes from retained results, so no batch within the
// result budget reaches this (`field-questions.service.test.ts`).
export const MAX_FIELD_QUESTIONS_BYTES = 4 * 1024 * 1024

// One sealed session input; its column is checked at this size (`0006_processing.sql`).
export const MAX_PROCESSING_INPUT_BYTES = 240 * 1024

// Retained results the sessions of one batch may publish, leaving the rest of the snapshot room.
export const SESSION_RESULT_BUDGET_BYTES = 384 * 1024

export const MAX_JOBS_PER_BATCH = 100

// What one session publishes, and a job's questions and flags.
export const MAX_JOB_RESULTS = 100

export const MIN_CHANNEL_SECRET_BYTES = 32

export const MAX_ACTIVITY_BATCHES = 100
