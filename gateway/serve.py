"""Single-owner POSIX server with a listener preserved across code reloads."""

import argparse
import logging
import os
import signal
import socket
import sys
from uuid import uuid4

import uvicorn

from .app import create_app

LISTENER = "MODEL_ROUTER_LISTENER_FD"
logger = logging.getLogger("uvicorn.error")


class RouterServer(uvicorn.Server):
    def __init__(self, config):
        super().__init__(config)
        self.generation = uuid4().hex
        self.pending = False
        self.reloading = False

    def request_reload(self):
        if not self.pending:
            logger.info("Reload requested. Waiting for active requests to finish.")
            self.pending = True

    async def on_tick(self, counter):
        if await super().on_tick(counter):
            return True
        if not self.pending:
            return False

        # An accepted connection can be reading its first headers or waiting
        # for another request between ASGI tasks. Let those clients finish.
        # Announce close on subsequent replies so polling clients release
        # keep-alive connections. Uvicorn rebuilds defaults every second.
        close = (b"connection", b"close")
        if close not in self.config.encoded_headers:
            self.config.encoded_headers.append(close)
        if close not in self.server_state.default_headers:
            self.server_state.default_headers.append(close)
        if self.server_state.connections or self.server_state.tasks:
            return False

        native = self.config.app.state.native_owner.task
        if native and not native.done():
            return False

        # No await between the idle check and stopping acceptance. Uvicorn
        # drains any last HTTP work before lifespan shutdown and re-exec.
        for server in self.servers:
            server.close()
        self.reloading = True
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8680)
    args = parser.parse_args()
    if not hasattr(signal, "SIGHUP"):
        parser.error("Hot reload requires POSIX. Use uvicorn directly on this platform.")

    app = create_app()
    config = uvicorn.Config(
        app, host=args.host, port=args.port, proxy_headers=False, access_log=False,
        ws="websockets-sansio", ws_max_size=65536, ws_per_message_deflate=False,
    )
    server = RouterServer(config)
    app.state.reload_server = server
    signal.signal(signal.SIGHUP, lambda *_: server.request_reload())
    inherited = os.environ.pop(LISTENER, None)
    if inherited is None:
        listener = config.bind_socket()
    else:
        listener = socket.socket(fileno=int(inherited))
    with listener:
        listener.set_inheritable(False)
        server.run(sockets=[listener.dup()])
        if not server.started:
            raise SystemExit(1)
        if server.reloading and not server.should_exit:
            logger.info("Reloading router on the existing listener")
            listener.set_inheritable(True)
            os.environ[LISTENER] = str(listener.fileno())
            os.execv(sys.executable, [sys.executable, "-m", "gateway.serve", *sys.argv[1:]])


if __name__ == "__main__":
    main()
