"""Local Linux TCP evidence. No command lines, environment or payload inspection."""

import os
import socket
import struct
import sys
from collections import deque
from pathlib import Path

# Linux uapi/linux/{sock_diag,inet_diag,netlink}.h
NETLINK_SOCK_DIAG = 4
SOCK_DIAG_BY_FAMILY = 20
NLM_F_REQUEST = 1
TCP_ESTABLISHED = 1
NO_COOKIE = b"\xff" * 8
NETLINK_HEADER = struct.Struct("=IHHII")
SOCKET_ID = struct.Struct("!HH16s16sI8s")
PROC = Path("/proc")
_recent_fds = deque(maxlen=32)


def _client_socket(client, server):
    """Ask the kernel for just the reverse (client) socket of this connection."""
    family = socket.AF_INET6 if ":" in client[0] else socket.AF_INET
    source = socket.inet_pton(family, client[0])
    destination = socket.inet_pton(family, server[0])
    socket_id = SOCKET_ID.pack(client[1], server[1], source, destination, 0, NO_COOKIE)
    # inet_diag_req_v2, with no dump flag so an absent connection is a miss.
    request = struct.pack(
        "=BBBBI", family, socket.IPPROTO_TCP, 0, 0, 1 << TCP_ESTABLISHED
    )
    size = NETLINK_HEADER.size + len(request) + len(socket_id)
    header = NETLINK_HEADER.pack(size, SOCK_DIAG_BY_FAMILY, NLM_F_REQUEST, 1, 0)
    with socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, NETLINK_SOCK_DIAG) as diag:
        diag.settimeout(0.05)
        diag.sendto(header + request + socket_id, (0, 0))
        reply, sender = diag.recvfrom(512)
    if sender != (0, 0) or len(reply) < NETLINK_HEADER.size + 72:
        return None
    _, kind, _, _, _ = NETLINK_HEADER.unpack_from(reply)
    message = reply[NETLINK_HEADER.size :]
    if kind != SOCK_DIAG_BY_FAMILY or message[1] != TCP_ESTABLISHED:
        return None
    # inet_diag_msg ends with the effective UID and socket inode.
    uid, inode = struct.unpack_from("=II", message, 64)
    if uid == os.getuid() and inode:
        return f"socket:[{inode}]"
    return None


def _find_descriptor(target):
    # Recent paths are search hints only. Recheck the inode even on keep-alive.
    recent = _recent_fds.copy()
    for fd in recent:
        try:
            if os.readlink(fd) == target:
                return fd
        except OSError:
            continue
    directories = dict.fromkeys(fd.parent.parent for fd in recent)
    for directory in PROC.iterdir():
        if directory.name.isdecimal():
            directories[directory] = None
    for directory in directories:
        try:
            if directory.stat().st_uid != os.getuid():
                continue
            for fd in (directory / "fd").iterdir():
                try:
                    if os.readlink(fd) == target:
                        _recent_fds.appendleft(fd)
                        return fd
                except OSError:
                    continue
        except OSError:
            continue
    return None


def local_caller(client, server):
    """Best effort for a connection to this host's own listener."""
    if not sys.platform.startswith("linux") or not client or not server:
        return {}
    if client[0] != server[0] or not client[1] or not server[1]:
        return {}
    try:
        target = _client_socket(client, server)
        if not target:
            return {}
        fd = _find_descriptor(target)
        if not fd:
            return {}
        directory = fd.parent.parent
        info = {"observed_pid": directory.name}
        name = (directory / "comm").read_text().strip()
        if name.isprintable():
            info["process"] = name[:64]
        for line in (directory / "cgroup").read_text().splitlines():
            for component in reversed(line.split("/")):
                if component.endswith(".service") and component.isprintable():
                    info["service"] = component[:180]
                    break
        if os.readlink(fd) == target:
            return info
    except (OSError, ValueError, OverflowError, struct.error):
        pass
    return {}
