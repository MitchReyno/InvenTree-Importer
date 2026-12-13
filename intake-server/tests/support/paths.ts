import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The intake-server package directory, whatever the depth of the test that asks. */
export const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** The shared test fixtures directory. */
export const FIXTURES = join(PACKAGE_ROOT, 'tests', 'fixtures')
