/** A file the migration runner applies. Any other file in the migrations directory is never applied. */
export const MIGRATION_FILE_NAME = /^\d{4}_[a-z_]+\.sql$/
