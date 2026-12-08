"""Bounded, advisory recognition at login; never an authentication signal."""

import ipaddress
import re
import unicodedata


def recognition(user_agent, remote_addr, *, direct_ip=False):
    result = {"browser_family": None, "os_family": None, "device_type": None, "ip_address": None}
    # Only an explicitly verified direct connection may supply its observed address.
    # Forwarded headers are intentionally not inputs to this function.
    if (
        direct_ip is True
        and isinstance(remote_addr, str)
        and len(remote_addr) <= 45
        and "%" not in remote_addr
    ):
        try:
            result["ip_address"] = str(ipaddress.ip_address(remote_addr))
        except ValueError:
            pass
    if not isinstance(user_agent, str) or not user_agent or len(user_agent) > 1024:
        return result
    try:
        if len(user_agent.encode("utf-8")) > 1024 or any(
            unicodedata.category(char).startswith("C") for char in user_agent
        ):
            return result
    except UnicodeError:
        return result
    for family, pattern in (
        ("samsung_internet", r"SamsungBrowser/"),
        ("opera", r"(?:OPR|OPiOS|Opera)/"),
        ("edge", r"(?:Edg|EdgA|EdgiOS|Edge)/"),
        ("firefox", r"(?:Firefox|FxiOS)/"),
        ("chrome", r"(?:Chrome|CriOS)/"),
        ("safari", r"Version/[^ ]+.*Safari/"),
    ):
        if re.search(pattern, user_agent):
            result["browser_family"] = family
            break
    for family, pattern in (
        ("ios", r"iPhone|iPad|iPod"),
        ("android", r"Android"),
        ("chromeos", r"CrOS"),
        ("windows", r"Windows (?:NT|Phone)"),
        ("macos", r"Macintosh|Mac OS X"),
        ("linux", r"Linux"),
    ):
        if re.search(pattern, user_agent):
            result["os_family"] = family
            break
    if re.search(r"iPad|Tablet", user_agent):
        result["device_type"] = "tablet"
    elif re.search(r"Mobile|iPhone|iPod|Windows Phone", user_agent):
        result["device_type"] = "mobile"
    elif result["os_family"] in ("windows", "macos", "linux", "chromeos"):
        result["device_type"] = "desktop"
    return result
