# bi-054-read-config-at-the-edges

The goal is for the intake server to read the environment only in `config.ts` and process entry points, pass settings to other code as arguments, and keep it that way with an ESLint rule. Placeholder only, no proposal or implementation planned yet.

The session worker's `main` is an entry point, so its environment reads already meet this rule. [`bi-031-explicit-agent-turn-state`](../archive/2026-12-27-bi-031-explicit-agent-turn-state/)'s task 9 (folded in from the cancelled `bi-080-split-session-turn-and-worker-start`) gathers the reads in its first block, before any pool opens, into one `readSessionWorkerConfig(env)` parse; it moves no read out of a non-entry file, which stays this change's work.
