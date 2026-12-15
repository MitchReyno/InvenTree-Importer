import { swapLogStream } from '../../src/events/log.ts'

// Loaded before each test file by the package's scripts and the named-file launcher: a test that does not capture its logging writes nothing and
// reads no clock for a timestamp. `captureLogs` gives a test its records.
swapLogStream(undefined)
