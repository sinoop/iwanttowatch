"""Optional check against GitHub Releases for newer iWantToWatch versions.

The server caches the latest release tag in memory so reading settings never
blocks on GitHub or exceeds the unauthenticated rate limit. Admins can turn
the check off completely for offline or private installations.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime

import httpx
from sqlalchemy.orm import Session

from iwanttowatch import __version__
from iwanttowatch.db import utcnow
from iwanttowatch.models import get_setting, set_setting

log = logging.getLogger(__name__)

RELEASES_API_URL = "https://api.github.com/repos/sinoop/iwanttowatch/releases/latest"
RELEASES_PAGE_URL = "https://github.com/sinoop/iwanttowatch/releases"
UPDATE_CHECK_SETTING = "update_check"

DEFAULT_CHECK_INTERVAL = 6 * 3600  # 6 hours between successful checks
DEFAULT_ERROR_RETRY_INTERVAL = 15 * 60  # 15 minutes after a failed check
DEFAULT_TIMEOUT = 5.0

_SEMVER_RE = re.compile(r"^[vV]?(\d+(?:\.\d+)*)$")


@dataclass(frozen=True)
class UpdateStatus:
    enabled: bool
    latest_version: str | None
    latest_release_url: str | None
    update_available: bool
    checked_at: datetime | None


def is_update_check_enabled(session: Session) -> bool:
    """Enabled by default unless an admin explicitly turns it off."""
    return get_setting(session, UPDATE_CHECK_SETTING) != "off"


def set_update_check_enabled(session: Session, enabled: bool) -> None:
    set_setting(session, UPDATE_CHECK_SETTING, "on" if enabled else "off")


def parse_version(raw: str | None) -> tuple[int, ...] | None:
    """Parse a release tag like 'v0.1.125' or '0.1.125' into an integer tuple."""
    if not raw:
        return None
    match = _SEMVER_RE.fullmatch(raw.strip())
    if not match:
        return None
    return tuple(int(part) for part in match.group(1).split("."))


def normalize_version(raw: str | None) -> str | None:
    """Strip any leading 'v' if the tag is a valid numeric release version."""
    parsed = parse_version(raw)
    if parsed is None:
        return None
    return ".".join(str(part) for part in parsed)


def is_newer_version(latest: str | None, current: str | None) -> bool:
    """Return True when `latest` is strictly newer than `current`."""
    latest_t = parse_version(latest)
    current_t = parse_version(current)
    if latest_t is None or current_t is None:
        return False
    width = max(len(latest_t), len(current_t))
    padded_latest = latest_t + (0,) * (width - len(latest_t))
    padded_current = current_t + (0,) * (width - len(current_t))
    return padded_latest > padded_current


class UpdateChecker:
    """In-memory cached checker for the latest GitHub release."""

    def __init__(
        self,
        api_url: str = RELEASES_API_URL,
        *,
        check_interval: float = DEFAULT_CHECK_INTERVAL,
        error_retry_interval: float = DEFAULT_ERROR_RETRY_INTERVAL,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> None:
        self._api_url = api_url
        self._check_interval = check_interval
        self._error_retry_interval = error_retry_interval
        self._timeout = timeout
        self._lock = threading.Lock()
        self._latest_version: str | None = None
        self._latest_release_url: str | None = None
        self._checked_at: datetime | None = None
        self._checked_at_mono: float | None = None
        self._last_ok: bool = False
        self._in_flight: bool = False

    def _fetch(self) -> tuple[str | None, str | None, bool]:
        try:
            response = httpx.get(
                self._api_url,
                headers={
                    "Accept": "application/vnd.github+json",
                    "User-Agent": f"iWantToWatch/{__version__}",
                },
                timeout=self._timeout,
                follow_redirects=True,
            )
            if response.status_code != 200:
                log.debug("GitHub update check returned HTTP %s", response.status_code)
                return None, None, False
            payload = response.json()
            if not isinstance(payload, dict):
                return None, None, False
            if payload.get("draft") or payload.get("prerelease"):
                return None, None, True
            tag = payload.get("tag_name")
            latest = normalize_version(tag if isinstance(tag, str) else None)
            if latest is None:
                return None, None, True
            raw_url = payload.get("html_url")
            release_url = (
                raw_url
                if isinstance(raw_url, str) and raw_url.startswith("https://")
                else RELEASES_PAGE_URL
            )
            return latest, release_url, True
        except Exception as exc:
            log.debug("GitHub update check failed: %s", exc)
            return None, None, False

    def _apply_result(self, latest: str | None, release_url: str | None, ok: bool) -> None:
        now_mono = time.monotonic()
        now_utc = utcnow()
        with self._lock:
            if ok:
                self._latest_version = latest
                self._latest_release_url = release_url
            self._last_ok = ok
            self._checked_at = now_utc
            self._checked_at_mono = now_mono
            self._in_flight = False

    def _refresh_in_background(self) -> None:
        latest, release_url, ok = self._fetch()
        self._apply_result(latest, release_url, ok)

    def check_now(self, current_version: str | None = None) -> UpdateStatus:
        """Synchronously fetch the latest release and update the cache."""
        with self._lock:
            self._in_flight = True
        latest, release_url, ok = self._fetch()
        self._apply_result(latest, release_url, ok)
        return self._snapshot(
            enabled=True,
            current_version=__version__ if current_version is None else current_version,
        )

    def get_status(self, *, enabled: bool, current_version: str | None = None) -> UpdateStatus:
        """Return cached update status, refreshing in the background when stale."""
        if not enabled:
            return UpdateStatus(
                enabled=False,
                latest_version=None,
                latest_release_url=None,
                update_available=False,
                checked_at=None,
            )
        should_refresh = False
        now_mono = time.monotonic()
        with self._lock:
            interval = self._check_interval if self._last_ok else self._error_retry_interval
            stale = self._checked_at_mono is None or (now_mono - self._checked_at_mono) >= interval
            if stale and not self._in_flight:
                self._in_flight = True
                should_refresh = True
        if should_refresh:
            threading.Thread(
                target=self._refresh_in_background,
                name="update-check",
                daemon=True,
            ).start()
        return self._snapshot(
            enabled=True,
            current_version=__version__ if current_version is None else current_version,
        )

    def _snapshot(self, *, enabled: bool, current_version: str) -> UpdateStatus:
        with self._lock:
            latest = self._latest_version
            release_url = self._latest_release_url
            checked_at = self._checked_at
        available = is_newer_version(latest, current_version)
        return UpdateStatus(
            enabled=enabled,
            latest_version=latest,
            latest_release_url=release_url,
            update_available=available,
            checked_at=checked_at,
        )
