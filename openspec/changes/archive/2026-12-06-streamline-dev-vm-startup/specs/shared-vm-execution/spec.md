## MODIFIED Requirements

### Requirement: Agent VM size

The Lima template SHALL size the development agent VM at 4 CPUs, 4 GiB of memory and a 20 GiB disk. `pnpm vm:setup` SHALL change a stopped existing VM's CPUs and memory to the template's, grow a smaller disk to the template's and keep a larger one, then start it. It SHALL NOT stop a running VM to resize it: it SHALL report the size it found and how to apply the template's, and continue. A rerun on a VM already at the template's size SHALL change nothing.

#### Scenario: Stopped VM at the old size

- **GIVEN** a stopped agent VM with 2 CPUs and 2 GiB
- **WHEN** `pnpm vm:setup` runs
- **THEN** it edits the VM to 4 CPUs and 4 GiB, starts it and reports the change

#### Scenario: Stopped VM with a small disk

- **GIVEN** a stopped agent VM at the template's CPUs and memory with a 12 GiB disk
- **WHEN** `pnpm vm:setup` runs
- **THEN** it grows the disk to 20 GiB and starts the VM; a VM with a 40 GiB disk keeps it

#### Scenario: Running VM at the old size

- **GIVEN** a running agent VM with 2 CPUs and 2 GiB
- **WHEN** `pnpm vm:setup` runs
- **THEN** it leaves the VM running at its size, says to stop it and run setup again to resize, and completes the other steps
