# VM pairing test fixtures

**Purpose** — Supply pre-generated mTLS pairings for shared-VM tests without running `openssl` per test.

**Include** — Fixture layout, trust boundary and regeneration command.

**Exclude** — See [testing](../../../TESTING.md) for tier rules and `tests/support/vm-pairing.ts` for the copy helper.

The private keys under `a/` and `b/` are test-only, self-signed throwaway credentials trusted nowhere outside local automated tests. They carry no access to any real host, service or environment.

- `a/` and `b/` are independent test CAs, each signing `bench-coordinator` and `bench-guest` leaf certificates valid past 2100.
- `pairedCertificates(root, pairing = 'a')` copies the chosen pairing into a test scratch directory. Tests that need a second untrusted CA (for impostor checks) pass `'b'`.
- Regenerate with `node intake-server/scripts/regenerate-vm-pairing-fixtures.cjs`. Tests never run `openssl`.
