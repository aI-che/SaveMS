"""SSRF-protected asynchronous HTTP redirect chain resolver."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlparse

import httpx

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_METADATA_IPS = {
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("169.254.170.2"),
    ipaddress.ip_address("fd00:ec2::254"),
}
_BLOCKED_HOST_SUFFIXES = (".local", ".localhost", ".internal", ".home.arpa")
_ALLOWED_SCHEMES = ("http", "https")


def is_blocked_ip(ip_str: str) -> bool:
    """Return True if an IP address is private, loopback, link-local, metadata, or non-global."""
    try:
        ip = ipaddress.ip_address(ip_str.strip("[]"))
    except ValueError:
        return True

    # Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped

    if ip in _METADATA_IPS:
        return True
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    ):
        return True
    if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NET:
        return True
    return not ip.is_global


async def validate_url_ssrf(url: str, dns_timeout: float = 1.5) -> tuple[bool, str | None, bool]:
    """Validate URL scheme, hostname, and resolved IP addresses against SSRF.

    Returns ``(allowed, reason_if_blocked, is_nxdomain)``.
    """
    try:
        parsed = urlparse(url)
    except ValueError:
        return False, "invalid_url", False

    if parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        return False, f"blocked_scheme:{parsed.scheme}", False

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return False, "missing_host", False

    if host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES):
        return False, f"blocked_host:{host}", False

    # Check if host is an IP literal directly
    try:
        ipaddress.ip_address(host.strip("[]"))
        if is_blocked_ip(host):
            return False, f"ssrf_blocked_ip:{host}", False
        return True, None, False
    except ValueError:
        pass

    # Resolve DNS asynchronously and check every returned IP
    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    loop = asyncio.get_running_loop()
    try:
        infos = await asyncio.wait_for(
            loop.getaddrinfo(host, port, type=socket.SOCK_STREAM),
            timeout=dns_timeout,
        )
    except (socket.gaierror, OSError):
        return False, "nxdomain", True
    except asyncio.TimeoutError:
        return False, "dns_timeout", False

    if not infos:
        return False, "nxdomain", True

    for info in infos:
        sockaddr = info[4]
        ip_str = sockaddr[0]
        if is_blocked_ip(ip_str):
            return False, f"ssrf_blocked_ip:{ip_str}", False

    return True, None, False


@dataclass
class RedirectResult:
    original_url: str
    final_url: str
    redirect_chain: list[str] = field(default_factory=list)
    final_domain: str = ""
    ssrf_blocked: bool = False
    nxdomain: bool = False
    error: str | None = None


async def resolve_redirect_chain(
    url: str,
    max_hops: int = 5,
    timeout_s: float = 2.5,
) -> RedirectResult:
    """Resolve HTTP redirects hop-by-hop with strict SSRF checks on every hop."""
    normalized = url.strip()
    if not normalized.lower().startswith(("http://", "https://")):
        normalized = f"https://{normalized}"

    parsed_orig = urlparse(normalized)
    orig_host = (parsed_orig.hostname or "").lower().rstrip(".")

    chain: list[str] = [normalized]
    current_url = normalized
    final_host = orig_host

    headers = {
        "User-Agent": "SaveMS-DomainInspector/1.0 (+privacy-only)",
        "Accept": "*/*",
    }

    async with httpx.AsyncClient(
        follow_redirects=False,
        timeout=httpx.Timeout(timeout_s, connect=min(1.5, timeout_s)),
        verify=True,
    ) as client:
        for _ in range(max_hops):
            allowed, block_reason, is_nx = await validate_url_ssrf(
                current_url, dns_timeout=min(1.5, timeout_s)
            )
            if not allowed:
                is_ssrf = bool(block_reason and block_reason.startswith(("ssrf_", "blocked_")))
                return RedirectResult(
                    original_url=normalized,
                    final_url=current_url,
                    redirect_chain=chain,
                    final_domain=final_host,
                    ssrf_blocked=is_ssrf,
                    nxdomain=is_nx,
                    error=block_reason,
                )

            try:
                resp = await client.head(current_url, headers=headers)
                if resp.status_code in (405, 403, 501):
                    async with client.stream("GET", current_url, headers=headers) as get_resp:
                        status_code = get_resp.status_code
                        location = get_resp.headers.get("location")
                else:
                    status_code = resp.status_code
                    location = resp.headers.get("location")
            except httpx.TimeoutException:
                return RedirectResult(
                    original_url=normalized,
                    final_url=current_url,
                    redirect_chain=chain,
                    final_domain=final_host,
                    error="timeout",
                )
            except httpx.HTTPError as exc:
                return RedirectResult(
                    original_url=normalized,
                    final_url=current_url,
                    redirect_chain=chain,
                    final_domain=final_host,
                    error=f"http_error:{type(exc).__name__}",
                )

            if status_code in (301, 302, 303, 307, 308) and location:
                next_url = urljoin(current_url, location.strip())
                # Validate next hop immediately before adding to chain
                next_allowed, next_reason, next_nx = await validate_url_ssrf(
                    next_url, dns_timeout=min(1.5, timeout_s)
                )
                if not next_allowed:
                    is_ssrf = bool(next_reason and next_reason.startswith(("ssrf_", "blocked_")))
                    return RedirectResult(
                        original_url=normalized,
                        final_url=current_url,
                        redirect_chain=chain,
                        final_domain=final_host,
                        ssrf_blocked=is_ssrf,
                        nxdomain=next_nx,
                        error=next_reason,
                    )
                if next_url in chain:
                    # Redirect loop detected
                    return RedirectResult(
                        original_url=normalized,
                        final_url=current_url,
                        redirect_chain=chain,
                        final_domain=final_host,
                        error="redirect_loop",
                    )
                chain.append(next_url)
                current_url = next_url
                final_host = (urlparse(current_url).hostname or final_host).lower().rstrip(".")
                continue

            # Non-redirect terminal response
            break

    return RedirectResult(
        original_url=normalized,
        final_url=current_url,
        redirect_chain=chain,
        final_domain=final_host,
    )
