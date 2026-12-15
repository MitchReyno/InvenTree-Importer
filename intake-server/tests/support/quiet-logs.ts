import { swapLogStream } from '../../src/events/log.ts'

// Preloaded by every test script: a test that does not capture its logging writes nothing and
// reads no clock for a timestamp. `captureLogs` gives a test its records.
swapLogStream(undefined)
