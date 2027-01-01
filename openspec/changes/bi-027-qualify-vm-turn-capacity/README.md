# Qualify VM turn capacity

BI-027 still needs checks on the resized local Apple Silicon VM and Raspberry Pi 5. The capacity changes merged in #303. The resized 4 GiB VM reports a capacity of three turns, and three real Claude turns ran at once on it on 2026-12-29 ([BI-026](../archive/2027-01-01-bi-026-qualify-vm-relay-concurrency/)). That was not a check of the limit itself. Obtain approval before live checks on either host.

See the [archived implementation](../archive/2026-12-01-fit-vm-turns-to-capacity/) for the original scope and evidence. This brief covers only the outstanding work.
