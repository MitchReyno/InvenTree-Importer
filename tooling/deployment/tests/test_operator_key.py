"""Run operator-key.sh and the personal provisioning scripts against a fake guest. operator-key.sh
makes a key only when neither side has one and never replaces either; the provisioning scripts no
longer use a key, publish no port and leave any key file where it is."""

import json
import os
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

BRIDGE = Path(__file__).resolve().parents[1] / "bridge"

# `limactl shell --workdir=/ <vm> [sudo] <command...>` runs the command here. Docker is logged;
# `inspect` prints the mounts recorded for a container in $CONTAINERS, or fails when it has none;
# `ps --all --filter name=^/<name>$` lists it when it is recorded, as Docker confirms absence.
FAKE_LIMACTL = r"""#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
if [ "$1" = docker ]; then
  shift
  if [ "$1" = inspect ]; then
    for name; do :; done
    [ -f "$CONTAINERS/$name" ] || exit 1
    cat "$CONTAINERS/$name"
    exit 0
  fi
  if [ "$1" = ps ]; then
    name=$(printf '%s\n' "$*" | sed -n 's/.*name=^\/\([^$]*\)\$.*/\1/p')
    [ -f "$CONTAINERS/$name" ] && printf '%s\n' "$name"
    exit 0
  fi
  printf '%s\n' "$*" >> "$DOCKER_LOG"
  "$FAKE_PYTHON" -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "$@" >> "$DOCKER_ARGS"
  exit 0
fi
exec "$@"
"""

BUNDLE = "node --no-experimental-strip-types --enable-source-maps dist/guest/"
EGRESS = "python3 /opt/guest-tools/guest-egress.py"
# Each provider service's container name, the role its launch record names and its command.
SERVICES = {
    "claude": [
        ("bench-claude-egress", "egress", EGRESS),
        ("bench-claude-management", "credential", BUNDLE + "credential-main.mjs"),
        ("bench-claude-catalog", "catalog", BUNDLE + "catalog-main.mjs"),
    ],
    "codex": [
        ("bench-codex-egress", "egress", EGRESS),
        ("bench-codex-management", "credential", BUNDLE + "credential-main.mjs"),
    ],
}

# Creates directories for `install -d`, copies for a file install, and ignores ownership and mode.
FAKE_INSTALL = r"""#!/bin/sh
directory=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    -d) directory=yes;;
    -m|-o|-g) shift;;
    *) if [ "$directory" = yes ]; then mkdir -p "$1"; else set -- "$@"; break; fi;;
  esac
  shift
done
[ "$directory" = yes ] && exit 0
cat "$1" > "$2"
"""

FAKE_SHA256SUM = '#!/bin/sh\nexec shasum -a 256 "$@"\n'

# Ownership and mode need root; the tests check contents only.
NO_OP = "#!/bin/sh\nexit 0\n"

# A guest whose shell checks fail, as when the VM stops answering.
FAILING_LIMACTL = r"""#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
[ "$1" = sh ] && exit 255
exec "$@"
"""


def executable(path, text):
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class OperatorKey(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        root = Path(self.directory.name)
        self.bin = root / "bin"
        self.bin.mkdir()
        executable(self.bin / "limactl", FAKE_LIMACTL)
        executable(self.bin / "install", FAKE_INSTALL)
        executable(self.bin / "sha256sum", FAKE_SHA256SUM)
        executable(self.bin / "chown", NO_OP)
        executable(self.bin / "chmod", NO_OP)
        self.guest = root / "guest-dir"
        (self.guest / "guest").mkdir(parents=True)
        self.key_file = root / "host" / "vm-operator-key"
        self.key_file.parent.mkdir()
        self.docker_log = root / "docker.log"
        self.docker_log.touch()
        self.docker_args = root / "docker-args.jsonl"
        self.containers = root / "containers"
        self.containers.mkdir()

    def tearDown(self):
        self.directory.cleanup()

    @property
    def guest_key(self):
        return self.guest / "operator" / "key"

    def run_script(self, name, *args, **extra):
        env = {
            **extra,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "HOME": self.directory.name,
            "DOCKER_LOG": str(self.docker_log),
            "DOCKER_ARGS": str(self.docker_args),
            "FAKE_PYTHON": sys.executable,
            "CONTAINERS": str(self.containers),
        }
        return subprocess.run(
            ["bash", str(BRIDGE / name), *args],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    def ensure_key(self):
        return self.run_script(
            "operator-key.sh", "bench-agent-test", str(self.guest), str(self.key_file)
        )

    def put_guest_key(self, text):
        self.guest_key.parent.mkdir(exist_ok=True)
        self.guest_key.write_text(text)

    def test_neither_side_makes_one_key_on_both(self):
        result = self.ensure_key()
        self.assertEqual(result.returncode, 0, result.stderr)
        host = self.key_file.read_text()
        self.assertRegex(host, r"^[0-9a-f]{64}\n$")
        self.assertEqual(self.guest_key.read_text(), host)

    def test_guest_key_without_host_file_is_refused_and_nothing_is_made(self):
        self.put_guest_key("guest-key\n")
        result = self.ensure_key()
        self.assertEqual(result.returncode, 3)
        self.assertIn("vm_operator_key_mismatch", result.stderr)
        self.assertFalse(self.key_file.exists())
        self.assertEqual(self.guest_key.read_text(), "guest-key\n")

    def test_different_keys_are_refused_and_neither_changes(self):
        self.put_guest_key("guest-key\n")
        self.key_file.write_text("host-key\n")
        result = self.ensure_key()
        self.assertEqual(result.returncode, 3)
        self.assertEqual(self.key_file.read_text(), "host-key\n")
        self.assertEqual(self.guest_key.read_text(), "guest-key\n")

    def test_host_key_without_guest_key_is_refused_and_not_installed(self):
        self.key_file.write_text("host-key\n")
        result = self.ensure_key()
        self.assertEqual(result.returncode, 3)
        self.assertIn("vm_operator_key_mismatch", result.stderr)
        self.assertFalse(self.guest_key.exists())
        self.assertEqual(self.key_file.read_text(), "host-key\n")

    def test_an_empty_guest_key_is_refused_and_not_replaced(self):
        for host in (None, "host-key\n"):
            with self.subTest(host=host):
                self.put_guest_key("")
                if host:
                    self.key_file.write_text(host)
                elif self.key_file.exists():
                    self.key_file.unlink()
                result = self.ensure_key()
                self.assertEqual(result.returncode, 3)
                self.assertEqual(self.guest_key.read_text(), "")
                self.assertEqual(self.key_file.exists(), host is not None)

    def test_a_failed_guest_check_stops_before_any_key_is_made(self):
        executable(self.bin / "limactl", FAILING_LIMACTL)
        result = self.ensure_key()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.key_file.exists())
        self.assertFalse(self.guest_key.exists())

    def test_matching_keys_change_nothing(self):
        self.put_guest_key("same-key\n")
        self.key_file.write_text("same-key\n")
        result = self.ensure_key()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.guest_key.read_text(), "same-key\n")

    def provision(self, provider):
        script = {"claude": "personal-claude.sh", "codex": "personal-codex.sh"}[
            provider
        ]
        return self.run_script(
            script, "bench-agent-test", str(self.guest), "runner:test"
        )

    def key_files(self):
        """Each key file's bytes and modification time, or None when it is absent."""
        return {
            path: (path.read_bytes(), path.stat().st_mtime_ns)
            if path.exists()
            else None
            for path in (self.key_file, self.guest_key)
        }

    def test_provisioning_succeeds_with_a_missing_or_mismatched_key_and_touches_neither(
        self,
    ):
        cases = {
            "both missing": (None, None),
            "guest only": (None, "guest-key\n"),
            "host only": ("host-key\n", None),
            "mismatched": ("host-key\n", "guest-key\n"),
        }
        for provider in ("claude", "codex"):
            for name, (host, guest) in cases.items():
                with self.subTest(provider=provider, keys=name):
                    for path in (self.key_file, self.guest_key):
                        path.unlink(missing_ok=True)
                    if host is not None:
                        self.key_file.write_text(host)
                    if guest is not None:
                        self.put_guest_key(guest)
                    before = self.key_files()
                    self.docker_log.write_text("")
                    result = self.provision(provider)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertNotIn("vm_operator_key_mismatch", result.stderr)
                    self.assertEqual(self.key_files(), before)
                    runs = [
                        call
                        for call in self.docker_log.read_text().splitlines()
                        if call.startswith("run ")
                    ]
                    self.assertTrue(runs)

    def test_provisioning_publishes_no_port_and_gives_no_operator_origin_or_key(self):
        for provider in ("claude", "codex"):
            with self.subTest(provider):
                self.docker_log.write_text("")
                result = self.provision(provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                runs = [
                    call
                    for call in self.docker_log.read_text().splitlines()
                    if call.startswith("run ")
                ]
                self.assertTrue(runs)
                for run in runs:
                    self.assertNotIn(" -p ", run)
                    self.assertNotIn("--publish", run)
                    self.assertNotIn("14315", run)
                    self.assertNotIn("14317", run)
                    self.assertNotIn("INTAKE_OPERATOR_ORIGIN", run)
                    self.assertNotIn("/run/operator", run)
                    self.assertNotIn(f"{self.guest}/operator", run)

    def test_provisioning_replaces_only_its_own_containers_and_keeps_state(self):
        for provider, own, kept in (
            (
                "claude",
                "bench-claude-egress bench-claude-management bench-claude-catalog",
                "claude-versions",
            ),
            ("codex", "bench-codex-egress bench-codex-management", "codex-versions"),
        ):
            with self.subTest(provider):
                self.docker_log.write_text("")
                # Both containers exist and belong to this installation.
                for name in own.split():
                    (self.containers / name).write_text(f"{self.guest}/{kept} ")
                (self.guest / kept).mkdir(exist_ok=True)
                (self.guest / kept / "sign-in").write_text("kept")
                result = self.provision(provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                calls = self.docker_log.read_text().splitlines()
                self.assertEqual(calls[0], f"rm -f {own}")
                removals = [call for call in calls if call.startswith("rm")]
                self.assertEqual(removals, [f"rm -f {own}"])
                self.assertEqual((self.guest / kept / "sign-in").read_text(), "kept")

    def test_provisioning_refuses_containers_of_another_installation(self):
        for provider, name in (
            ("claude", "bench-claude-management"),
            ("codex", "bench-codex-egress"),
        ):
            with self.subTest(provider):
                self.docker_log.write_text("")
                (self.containers / name).write_text("/home/dev/other-install/operator ")
                result = self.provision(provider)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"vm_guest_service_conflict: {name}", result.stderr)
                self.assertEqual(self.docker_log.read_text(), "")
                (self.containers / name).unlink()

    def test_verify_only_refuses_to_make_a_key_when_both_are_missing(self):
        result = self.run_script(
            "operator-key.sh",
            "bench-agent-test",
            str(self.guest),
            str(self.key_file),
            INTAKE_OPERATOR_KEY_VERIFY_ONLY="1",
        )
        self.assertEqual(result.returncode, 3)
        self.assertFalse(self.key_file.exists())
        self.assertFalse(self.guest_key.exists())

    def test_the_claude_catalogue_has_no_network_and_reads_the_token_versions_only(
        self,
    ):
        # Its CLI holds the token, so like a turn it reaches only the Anthropic-only egress socket.
        self.docker_log.write_text("")
        result = self.provision("claude")
        self.assertEqual(result.returncode, 0, result.stderr)
        runs = [
            call
            for call in self.docker_log.read_text().splitlines()
            if call.startswith("run ")
        ]
        catalog = [call for call in runs if "bench-claude-catalog" in call]
        self.assertEqual(len(catalog), 1)
        self.assertIn("--network=none", catalog[0])
        self.assertNotIn(" -p ", catalog[0])
        self.assertIn(
            f"type=bind,src={self.guest}/egress,dst=/run/egress,readonly", catalog[0]
        )
        self.assertIn(
            f"type=bind,src={self.guest}/claude-versions,dst=/run/claude-versions,readonly",
            catalog[0],
        )
        self.assertNotIn("/run/operator", catalog[0])
        # Management checks tokens against the models endpoint, so it too has only the egress socket.
        management = [call for call in runs if "bench-claude-management" in call]
        self.assertIn("--network=none", management[0])
        self.assertIn(
            f"type=bind,src={self.guest}/egress,dst=/run/egress,readonly", management[0]
        )

    def test_only_the_management_containers_receive_the_pairing_identity(self):
        # The status-only endpoint authenticates as the paired guest; the egress services don't.
        pairing = f"type=bind,src={self.guest}/guest,dst=/run/bench-pair,readonly"
        for provider in ("claude", "codex"):
            with self.subTest(provider):
                self.docker_log.write_text("")
                result = self.provision(provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                runs = [
                    call
                    for call in self.docker_log.read_text().splitlines()
                    if call.startswith("run ")
                ]
                management = [
                    call for call in runs if f"bench-{provider}-management" in call
                ]
                egress = [call for call in runs if f"bench-{provider}-egress" in call]
                self.assertEqual(len(management), 1)
                self.assertEqual(len(egress), 1)
                self.assertIn(pairing, management[0])
                self.assertNotIn("/run/bench-pair", egress[0])
                self.assertNotIn(f"{self.guest}/guest,", egress[0])

    def run_calls(self):
        """The arguments of each `docker run` the guest engine received, in order."""
        if not self.docker_args.exists():
            return []
        calls = [json.loads(line) for line in self.docker_args.read_text().splitlines()]
        return [call for call in calls if call[:1] == ["run"]]

    def test_every_provider_service_starts_from_its_bundle(self):
        for provider, services in SERVICES.items():
            with self.subTest(provider):
                self.docker_args.unlink(missing_ok=True)
                result = self.provision(provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                calls = self.run_calls()
                self.assertEqual(len(calls), len(services))
                for call, (name, _role, command) in zip(calls, services, strict=True):
                    self.assertEqual(call[call.index("--name") + 1], name)
                    self.assertEqual(
                        " ".join(call).split(" runner:test ", 1)[1], command
                    )
                    self.assertNotIn("tsx", " ".join(call))

    def test_each_service_start_is_recorded_on_stderr_with_its_exact_arguments(self):
        for provider, services in SERVICES.items():
            with self.subTest(provider):
                self.docker_args.unlink(missing_ok=True)
                result = self.provision(provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                records = [
                    json.loads(line)
                    for line in result.stderr.splitlines()
                    if line.startswith('{"event":"guest_launch"')
                ]
                self.assertEqual(
                    [(record["name"], record["role"]) for record in records],
                    [(name, role) for name, role, _command in services],
                )
                for record in records:
                    self.assertEqual(record["image"], "runner:test")
                # One provisioning run names all of its services.
                self.assertEqual(len({record["run_id"] for record in records}), 1)
                self.assertRegex(
                    records[0]["run_id"],
                    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
                )
                self.assertEqual(
                    [record["args"] for record in records], self.run_calls()
                )
                self.assertEqual(result.stdout, "")

    def test_a_container_without_mounts_is_not_removed(self):
        (self.containers / "bench-claude-egress").write_text(" ")
        result = self.provision("claude")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("vm_guest_service_conflict: bench-claude-egress", result.stderr)
        self.assertEqual(self.docker_log.read_text(), "")


if __name__ == "__main__":
    unittest.main()
