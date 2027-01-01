// Preloaded into each Vitest worker of a guarded project (`--import`), so the patches are in
// place before Vitest and jsdom load and save references to watched exports, such as jsdom's
// `Worker` for synchronous XHR. It installs only; a guarded file's setup turns the guard on.
import { install } from './guard.mjs'

install()
