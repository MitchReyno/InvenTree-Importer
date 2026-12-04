## MODIFIED Requirements

### Requirement: The runner image is kept current

Each runner image SHALL carry a digest of the source inputs of the build stages it was built from; files only other stages copy SHALL NOT change it. The runner SHALL be built on an app image stage without the UI. When the launcher manages the VM, it SHALL check before starting the relays that the guest image digest matches the checkout, that each guest service runs that image for the current origin, and that the browser policy matches the checkout. A missing or stale guest image SHALL be rebuilt and loaded, and the guest services that run from it restarted, with the startup output saying so. A stale local image SHALL be built while the VM boots.

Before the relays start, the launcher SHALL remove the runner images no container uses. When this run booted the VM, it SHALL first remove stopped turn containers created before that boot, never one that is running or was created since; on a VM that was already running it SHALL leave turn containers alone, since another relay may own them. After moving the services to the current image, whichever run loaded it, it SHALL remove the image they ran before. It SHALL remove only images labelled as runner images and never one a container uses. A failed removal SHALL be reported and SHALL NOT stop startup. `pnpm vm:setup` SHALL remove unused runner images the same way, but SHALL NOT remove turn containers.

#### Scenario: Guest code changed

- **GIVEN** a managed VM whose runner image was built before a change to `intake-server/src/agents/shared-vm/`
- **WHEN** `pnpm dev` starts
- **THEN** it rebuilds and reloads the runner image, restarts the guest services, then starts the relays, and the summary says the image was refreshed

#### Scenario: Only the UI changed

- **GIVEN** a managed VM whose runner image matches the checkout except for a change under `frontend/src/`
- **WHEN** `pnpm dev` starts
- **THEN** it doesn't build or load the runner image

#### Scenario: Refresh failed part-way

- **GIVEN** a previous start loaded the current runner image but failed while reprovisioning the guest services
- **WHEN** `pnpm dev` starts again
- **THEN** it sees the services still on the old image and reprovisions them before starting the relays, without rebuilding

#### Scenario: Image current

- **GIVEN** a local and a guest runner image whose digests match the checkout
- **WHEN** `pnpm dev` starts
- **THEN** it doesn't build or load anything

#### Scenario: Replaced image removed

- **GIVEN** a stale guest runner image that the guest services run
- **WHEN** `pnpm dev` loads the new image and reprovisions the services
- **THEN** the image the services ran before is removed, and the output says how much space was freed

#### Scenario: Turn containers left by a stopped VM

- **GIVEN** a stopped VM with exited `bench-tool-*` containers that hold an older runner image
- **WHEN** `pnpm dev` boots it with VM management
- **THEN** the exited containers and the image only they held are removed before the relays start

#### Scenario: VM already running

- **GIVEN** a running VM with exited `bench-tool-*` containers
- **WHEN** `pnpm dev` starts with VM management
- **THEN** the turn containers and the images they hold are kept

### Requirement: A failed image refresh stops startup

If the rebuild or load fails, startup SHALL fail before any relay starts, and shutdown SHALL follow the existing stop rules. A load that fails because the guest ran out of disk SHALL fail with `vm_disk_full`, naming the VM and how to free space or grow its disk; any other failed rebuild or load SHALL fail with `vm_runner_image_refresh_failed`. A refresh SHALL check the operator key as `pnpm vm:setup` does before reprovisioning. With VM management off, a stale image SHALL produce a warning naming `pnpm vm:setup`, and nothing is rebuilt.

#### Scenario: Rebuild fails

- **GIVEN** a stale runner image and a failing build
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_runner_image_refresh_failed`, no relay starts, and the VM is stopped only if this run booted it and `INTAKE_VM_KEEP_RUNNING` is not true

#### Scenario: Guest disk full

- **GIVEN** a stale runner image and a guest whose disk fills during the load
- **WHEN** `pnpm dev` starts with VM management, or `pnpm vm:setup` runs
- **THEN** it fails with `vm_disk_full` naming the VM and how to make room, and no guest service is reprovisioned

#### Scenario: Refresh with a missing or mismatched operator key

- **GIVEN** a stale runner image, and a host operator key file that is missing or differs from the guest's key
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_operator_key_mismatch` before any guest service is reprovisioned, no relay starts, and neither key changes

#### Scenario: Unmanaged VM with a stale image

- **GIVEN** `INTAKE_VM_MANAGED=false` and a stale runner image
- **WHEN** `pnpm dev` starts
- **THEN** it warns that the image is stale, names `pnpm vm:setup`, and starts as before
