// Trusted operator command: designates an InvenTree server as writable for one target.
// See tooling/deployment/README.md. It never prints a token or a token file's path.
import '#/time/install.ts'
import { parseArgs } from 'node:util'
import { database } from '#/db/database.ts'
import { operationalDatabase, requireOperationalDatabase } from './config.ts'
import { designate } from './designate.service.ts'
import { designationRefusalLine, readTokenFile } from './designate-input.ts'
import { writeMarker, writeResult } from '#/events/interface-lines.ts'

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      origin: { type: 'string' },
      'confirm-origin': { type: 'string' },
      label: { type: 'string' },
      'gate-root': { type: 'string' },
      'writer-token-file': { type: 'string' },
      'reader-token-file': { type: 'string' },
    },
    strict: true,
  })
  const databaseUrl = process.env.INTAKE_OP_DATABASE_URL
  const target = values.target
  const origin = values.origin
  const label = values.label
  const gateRoot = values['gate-root']
  const writerTokenFile = values['writer-token-file']
  const readerTokenFile = values['reader-token-file']
  if (
    !databaseUrl ||
    !target ||
    !origin ||
    !label ||
    !gateRoot ||
    !writerTokenFile ||
    !readerTokenFile
  ) {
    throw new Error('explicit_designation_arguments_required')
  }
  operationalDatabase(databaseUrl)
  const writerToken = await readTokenFile(writerTokenFile)
  const readerToken = await readTokenFile(readerTokenFile)
  const db = database(databaseUrl)
  try {
    await requireOperationalDatabase(db.pool, databaseUrl)
    const result = await designate(db.pool, {
      targetId: target,
      origin,
      confirmOrigin: values['confirm-origin'],
      label,
      gateRoot,
      writerToken,
      readerToken,
    })
    writeResult('stdout', { event: 'designation_complete', ...result })
  } finally {
    await db.close()
  }
}

main().catch((error: unknown) => {
  writeMarker('stderr', designationRefusalLine(error))
  process.exitCode = 1
})
