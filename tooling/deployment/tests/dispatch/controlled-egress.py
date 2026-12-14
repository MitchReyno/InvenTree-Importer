"""Run the guest CONNECT handler on a temporary socket with no external DNS or dial."""
import asyncio
import importlib.util
import socket
import sys
from pathlib import Path

BRIDGE = Path(__file__).resolve().parents[2] / "bridge"
sys.path.insert(0, str(BRIDGE))
spec = importlib.util.spec_from_file_location("guest_egress", BRIDGE / "guest-egress.py")
egress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(egress)

root = Path(sys.argv[1])
egress.POLICY_PATH = Path(sys.argv[2])
egress.SOCKET = root / "run" / "egress" / egress.SOCKET.name
address = "93.184.216.34"


def resolve(host, port, **_options):
    """Only the selected provider can resolve. Record the actual policy at request time."""
    expected = "api.openai.com." if egress.ROUTE == "codex-key" else "api.anthropic.com."
    if host != expected or port != 443 or egress.load_policy() is None:
        raise OSError("unexpected destination or policy")
    (root / "resolved").write_text(host)
    return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", (address, port))]


async def main():
    local, remote = socket.socketpair()
    open_stream = asyncio.open_connection

    async def dial(host, port):
        if (host, port) != (address, 443):
            raise OSError("unexpected dial")
        return await open_stream(sock=local)

    with remote:
        socket.getaddrinfo = resolve
        asyncio.open_connection = dial
        server = await asyncio.start_unix_server(egress.handle, egress.SOCKET, limit=8192)
        async with server:
            print("ready", flush=True)
            await server.serve_forever()


asyncio.run(main())
