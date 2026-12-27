"""Resolve unkeyed routing permissions from saved policy and direct source evidence.

HTTP authentication and topology share this pure selection function. A selected
permission policy does not establish a caller's identity or prove a key exists.
"""

import ipaddress

from .schema import Client, Configuration

# Only classify the socket peer. A proxy cannot vouch for an internal client.
INTERNAL_NETWORKS = (
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("fc00::/7"),
)


def internal_address(source: str | None) -> bool:
    try:
        peer = ipaddress.ip_address(source)
    except (TypeError, ValueError):
        return False
    address = getattr(peer, "ipv4_mapped", None) or peer
    return any(address in network for network in INTERNAL_NETWORKS)


def resolve_unkeyed_policy(
    config: Configuration, source: str | None
) -> tuple[Client, str]:
    """Prefer the most specific source override, then the selected default."""
    try:
        address = ipaddress.ip_address(source)
    except (ValueError, TypeError):
        address = None
    network_clients = []
    for client in config.clients:
        if not client.enabled or not client.allow_network_auth:
            continue
        for value in client.source_networks:
            try:
                network = ipaddress.ip_network(value, strict=False)
            except ValueError:
                continue
            if address is not None and address in network:
                network_clients.append((network.prefixlen, client))
    if network_clients:
        network_clients.sort(key=lambda item: item[0], reverse=True)
        return network_clients[0][1], "source_network"

    default = next(
        (
            client
            for client in config.clients
            if client.id == config.security.anonymous_client_id and client.enabled
        ),
        None,
    )
    if default and address is not None:
        allowed = True
        if default.source_networks:
            allowed = False
            for value in default.source_networks:
                try:
                    network = ipaddress.ip_network(value, strict=False)
                except ValueError:
                    # The sibling loop above skips these; a bad entry must not
                    # turn every unkeyed request into a server error.
                    continue
                if address in network:
                    allowed = True
                    break
        if allowed:
            return default, "shared_access"
    return (
        Client(
            name="Unkeyed connection",
            kind="shared",
            route_names=[],
            allow_cloud=False,
        ),
        "shared_access",
    )
