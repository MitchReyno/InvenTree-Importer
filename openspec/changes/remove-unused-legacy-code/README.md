# remove-unused-legacy-code

Sweep the codebase for unused legacy code and remove it. Until real batches exist, drop pre-change database rows instead of keeping a path that can still read them; [AGENTS.md](../../../AGENTS.md#database-contents) states the rule. Once real batches exist, keep a compatibility path only where a migration cannot preserve records that continuing functionality needs. Placeholder only, no proposal or implementation planned yet.

## Candidates other changes left for this sweep

From `save-agent-settings-together` (BI-040), each kept because removing it was out of proportion to the change that stopped using it:

- The guest credential store's code that finishes a recorded `sign_out` or `remove_replaced` change. No command records one now.
- Claude's status `revision` and the `ProviderStatus` contract's Codex `signing_in` state. Nothing compares the first and no guest reports the second; dropping either changes `bench-provider-status/2` or the contract.
- The model catalogue's scope-row invalidation: `request_model_catalog_refresh`'s `p_invalidate`, `invalidation_seq` and its fence in `model-catalog/model-catalog.service.ts`, and the worker's discovery for a marked scope list. No route sets the mark since the refresh request lost `invalidate`; the tests set it through `intake-server/tests/support/catalog-mark.ts`.
