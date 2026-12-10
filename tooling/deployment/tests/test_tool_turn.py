"""Run tool-turn.sh against a fake container engine and check what each container mounts."""
import json
import os
from pathlib import Path
import shutil
import stat
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

BRIDGE = Path(__file__).resolve().parents[1] / "bridge"
# What relay.mjs runs with `sh -c`: the launch-record helper, then the launcher.
SCRIPT = (BRIDGE / "launch-record.sh").read_text() + (BRIDGE / "tool-turn.sh").read_text()
RUN_ID = "0f8fad5b-d9cb-469f-a165-70867728950e"

WORKER = "node --no-experimental-strip-types --enable-source-maps dist/guest/tool-worker.mjs"
SUPERVISOR = "node --no-experimental-strip-types --enable-source-maps dist/guest/guest-main.mjs"
EGRESS = "python3 /opt/guest-tools/guest-egress.py"
# What the supervisor container writes to its standard output: the guest's side of the turn.
GUEST_BYTES = "guest-bytes"
# The ID the fake engine gives the tag; every container runs it.
IMAGE_ID = "sha256:0123abcd"

# Logs each call and binds the worker socket when the worker container starts. Its interpreter
# comes from FAKE_PYTHON, an absolute path, so the launcher's own PATH can leave Python out.
FAKE_DOCKER = r'''#!/bin/sh
printf '%s\n' "$*" >> "$DOCKER_LOG"
"$FAKE_PYTHON" -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "$@" >> "$DOCKER_ARGS"
case "$*" in
  "image inspect "*)
    # The tag's image ID and its handshake label, which FAKE_LABEL sets; unset is no label.
    printf 'sha256:%s %s\n' "$FAKE_IMAGE_ID" "${FAKE_LABEL-}"
    exit 0;;
  *" node --no-experimental-strip-types --enable-source-maps dist/guest/tool-worker.mjs")
    for arg in "$@"; do
      case "$arg" in *:/run/turn) rpc=${arg%%:/run/turn};; esac
    done
    "$FAKE_PYTHON" -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])' "$rpc/worker.sock"
    echo worker-id;;
  *" node --no-experimental-strip-types --enable-source-maps dist/guest/guest-main.mjs")
    echo guest-bytes;;
esac
exit 0
'''

# The tools a stock agent VM gives the launcher besides the fakes: Alpine's busybox applets, and
# no Python, Node or jq.
STOCK_VM_TOOLS = ("sh", "mktemp", "rm", "mkdir", "grep", "head", "mv", "sleep", "sed", "cat", "tr")


# Creates directories for `install -d` and ignores ownership and mode, which need root.
FAKE_INSTALL = r'''#!/bin/sh
directory=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    -d) directory=yes;;
    -m|-o|-g) shift;;
    *) [ "$directory" = yes ] && mkdir -p "$1";;
  esac
  shift
done
exit 0
'''


def exposes(source, policy):
    """Whether binding `source` would expose `policy`: the same path, a parent of it or a
    path inside it, compared after resolving `..`, `.` and symbolic links as the engine would."""
    source = os.path.realpath(source)
    policy = os.path.realpath(policy)
    return (source == policy or policy.startswith(source.rstrip("/") + "/")
            or source.startswith(policy + "/"))


class ToolTurnMounts(unittest.TestCase):
    def run_turn(self, provider="claude", delivery=None, guest_name="guest-dir", label=None):
        # One root per run, so a test can run a turn for each provider.
        root = Path(self.directory.name) / provider
        root.mkdir()
        # No document reader runs in the guest: a turn needs no reader socket.
        guest = root / guest_name
        guest.mkdir()
        bin_dir = root / "bin"
        bin_dir.mkdir()
        for name, body in (("docker", FAKE_DOCKER), ("install", FAKE_INSTALL)):
            path = bin_dir / name
            path.write_text(body)
            path.chmod(path.stat().st_mode | stat.S_IXUSR)
        stock = root / "stock"
        stock.mkdir()
        for name in STOCK_VM_TOOLS:
            found = shutil.which(name)
            self.assertIsNotNone(found, name)
            (stock / name).symlink_to(found)
        log = root / "docker.log"
        self.arguments = root / "docker-args.jsonl"
        env = {"PATH": f"{bin_dir}:{stock}", "DOCKER_LOG": str(log),
               "DOCKER_ARGS": str(self.arguments), "TMPDIR": str(root),
               "FAKE_PYTHON": sys.executable, "FAKE_IMAGE_ID": "0123abcd"}
        if label is not None:
            env["FAKE_LABEL"] = label
        args = ["sh", "-c", SCRIPT, "tool-turn", str(guest), "runner:test", provider, RUN_ID]
        if delivery is not None:
            args.append(delivery)
        result = subprocess.run(args, env=env, check=True, capture_output=True, timeout=60)
        self.stdout = result.stdout.decode()
        self.stderr = result.stderr.decode()
        self.log = log.read_text()
        return [line for line in self.log.splitlines() if line.startswith("run ")]

    def launch_records(self):
        """The `guest_launch` records the launcher wrote to its standard error."""
        records = []
        for line in self.stderr.splitlines():
            if line.startswith("{"):
                record = json.loads(line)
                if record.get("event") == "guest_launch":
                    records.append(record)
        return records

    def run_calls(self):
        """The arguments of each `docker run` the fake engine received, in order."""
        calls = [json.loads(line) for line in self.arguments.read_text().splitlines()]
        return [call for call in calls if call[:1] == ["run"]]

    def test_every_container_starts_from_its_bundle(self):
        for provider in ("claude", "codex"):
            with self.subTest(provider=provider):
                runs = self.run_turn(provider)
                self.assertTrue(self.container(runs, "").endswith(f" {IMAGE_ID} " + WORKER))
                self.assertTrue(self.container(runs, "-peer").endswith(f" {IMAGE_ID} " + SUPERVISOR))
                self.assertTrue(self.container(runs, "-egress").endswith(f" {IMAGE_ID} " + EGRESS))
                for run in runs:
                    self.assertNotIn("tsx", run)
                    self.assertNotIn(".ts ", run + " ")

    def endpoints(self):
        """The worker's and the supervisor's argument lists, in launch order."""
        runs = self.run_calls()
        worker = next(a for a in runs if a[-1] == "dist/guest/tool-worker.mjs")
        supervisor = next(a for a in runs if a[-1] == "dist/guest/guest-main.mjs")
        return worker, supervisor

    def test_every_container_runs_the_inspected_image_id(self):
        self.run_turn(label="1")
        runs = self.run_calls()
        self.assertEqual(len(runs), 3)
        for args in runs:
            self.assertIn(IMAGE_ID, args)
            self.assertNotIn("runner:test", args)

    def test_the_handshake_follows_the_image_label(self):
        for label, expected in (("1", "1"), ("0", "0"), (None, "0"), ("yes", "0")):
            with self.subTest(label=label):
                self.directory.cleanup()
                self.directory = TemporaryDirectory(prefix="tt-", dir="/tmp")
                self.addCleanup(self.directory.cleanup)
                self.run_turn(label=label)
                for args in self.endpoints():
                    self.assertIn(f"INTAKE_VM_RAW_OUTPUT_HANDSHAKE={expected}", args)

    def test_each_container_start_is_recorded_on_stderr_with_its_exact_arguments(self):
        for provider in ("claude", "codex"):
            with self.subTest(provider=provider):
                self.run_turn(provider)
                records = self.launch_records()
                self.assertEqual([record["role"] for record in records],
                                 ["egress", "worker", "supervisor"])
                self.assertEqual(
                    [record["name"] for record in records],
                    [f"bench-tool-{RUN_ID}-egress", f"bench-tool-{RUN_ID}",
                     f"bench-tool-{RUN_ID}-peer"],
                )
                for record in records:
                    self.assertEqual(record["run_id"], RUN_ID)
                    self.assertEqual(record["image"], IMAGE_ID)
                # Compared with what the engine was actually handed, captured apart from the log.
                self.assertEqual([record["args"] for record in records], self.run_calls())

    def test_standard_output_carries_only_the_guest_and_cleanup_removes_the_exact_worker(self):
        for provider in ("claude", "codex"):
            with self.subTest(provider=provider):
                self.run_turn(provider)
                self.assertEqual(self.stdout, GUEST_BYTES + "\n")
                self.assertIn("rm -f worker-id\n", self.log)

    def test_records_escape_quotes_backslashes_and_control_characters(self):
        self.run_turn("claude", guest_name='guest "q\\x\ny\x01z\x1b')
        records = self.launch_records()
        self.assertEqual(len(records), 3, self.stderr)
        self.assertEqual([record["args"] for record in records], self.run_calls())
        worker = records[1]["args"]
        self.assertTrue(any('guest "q\\x\ny\x01z\x1b/tool-sessions:' in arg for arg in worker), worker)

    def test_file_delivery_reaches_only_the_tool_worker(self):
        for provider in ("claude", "codex"):
            runs = self.run_turn(provider, "file")
            self.assertIn("INTAKE_VM_EVIDENCE_DELIVERY=file", self.container(runs, ""))
            self.assertNotIn("INTAKE_VM_EVIDENCE_DELIVERY", self.container(runs, "-peer"))
            self.assertNotIn("INTAKE_VM_EVIDENCE_DELIVERY", self.container(runs, "-egress"))

    def test_invalid_delivery_is_refused_before_docker(self):
        with self.assertRaises(subprocess.CalledProcessError) as raised:
            self.run_turn("codex", "invalid")
        self.assertEqual(raised.exception.returncode, 2)
        self.assertIn(b"invalid_evidence_delivery", raised.exception.stderr)
        self.assertFalse(self.arguments.exists())

    def bind_sources(self, name):
        """Every host path the named container binds, read from its exact arguments."""
        calls = [json.loads(line) for line in self.arguments.read_text().splitlines()]
        [call] = [call for call in calls if call[:1] == ["run"] and f"--name={name}" in call
                  or (call[:1] == ["run"] and "--name" in call
                      and call[call.index("--name") + 1] == name)]
        sources = []
        for flag, value in zip(call, call[1:], strict=False):
            if flag in ("-v", "--volume"):
                sources.append(value.split(":", 1)[0])
            elif flag == "--mount":
                fields = dict(field.split("=", 1) for field in value.split(",") if "=" in field)
                sources.append(fields.get("source") or fields.get("src") or "")
            elif flag.startswith("--volume="):
                sources.append(flag.split("=", 1)[1].split(":", 1)[0])
            elif flag.startswith("--mount="):
                fields = dict(field.split("=", 1) for field in flag[8:].split(",") if "=" in field)
                sources.append(fields.get("source") or fields.get("src") or "")
        return sources

    def setUp(self):
        # Unix socket paths are limited to about 100 bytes, so keep the root short.
        self.directory = TemporaryDirectory(prefix="tt-", dir="/tmp")
        self.addCleanup(self.directory.cleanup)

    def container(self, runs, suffix):
        name = f"bench-tool-{RUN_ID}{suffix} "
        matches = [run for run in runs if name in run + " "]
        self.assertEqual(len(matches), 1, runs)
        return matches[0]

    def test_policy_is_writable_by_the_supervisor_and_readable_by_egress_only(self):
        for provider in ("claude", "codex"):
            with self.subTest(provider=provider):
                self.check_policy_mounts(provider)

    def check_policy_mounts(self, provider):
        runs = self.run_turn(provider)
        peer = self.container(runs, "-peer")
        egress = self.container(runs, "-egress")
        worker = self.container(runs, "")
        self.assertIn("INTAKE_VM_EVIDENCE_DELIVERY=file", worker)
        written = re.search(r"--volume (\S+/policy):/run/policy( |$)", peer)
        read = re.search(r"--volume (\S+/policy):/run/policy:ro( |$)", egress)
        self.assertIsNotNone(written, peer)
        self.assertIsNotNone(read, egress)
        # The egress reads the very directory the supervisor writes.
        policy = written.group(1)
        self.assertEqual(os.path.realpath(policy), os.path.realpath(read.group(1)))
        # No worker bind exposes that directory, a parent of it, or anything inside it, under
        # any destination name.
        sources = self.bind_sources(f"bench-tool-{RUN_ID}")
        self.assertTrue(sources, "the worker's binds were not found")
        for source in sources:
            self.assertFalse(exposes(source, policy), f"worker mounts {source}")
        self.assertNotIn("/run/policy", worker)

    def test_exposure_check_sees_through_equivalent_paths(self):
        policy = os.path.join(self.directory.name, "turn", "policy")
        os.makedirs(policy)
        for source in (policy, policy + "/../policy", os.path.dirname(policy),
                       os.path.join(policy, "policy.json"), policy + "/./"):
            with self.subTest(source=source):
                self.assertTrue(exposes(source, policy))
        self.assertFalse(exposes(os.path.join(self.directory.name, "turn", "rpc"), policy))

    def test_no_container_mounts_a_document_reader(self):
        runs = self.run_turn()
        for suffix in ("", "-peer", "-egress"):
            self.assertNotIn("/run/web", self.container(runs, suffix))

    def test_egress_no_longer_receives_protected_hosts_from_the_environment(self):
        egress = self.container(self.run_turn(), "-egress")
        self.assertNotIn("INTAKE_VM_PROTECTED_HOSTS", egress)


if __name__ == "__main__":
    unittest.main()
