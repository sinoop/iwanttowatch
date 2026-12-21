"""Tests for the optional GitHub release update check."""

from __future__ import annotations

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from iwanttowatch.updates import (
    RELEASES_API_URL,
    RELEASES_PAGE_URL,
    UpdateChecker,
    is_newer_version,
    normalize_version,
    parse_version,
)


def test_version_parsing_and_comparison() -> None:
    assert parse_version("v0.1.121") == (0, 1, 121)
    assert parse_version("0.1.125") == (0, 1, 125)
    assert parse_version("V1.2.0") == (1, 2, 0)
    assert parse_version("v0.2.0-rc1") is None
    assert parse_version("not-a-version") is None
    assert parse_version(None) is None

    assert normalize_version("v0.1.125") == "0.1.125"
    assert normalize_version("0.2.0-beta") is None

    assert is_newer_version("0.1.125", "0.1.121") is True
    assert is_newer_version("v0.2.0", "0.1.999") is True
    assert is_newer_version("1.0.0", "0.9.9") is True
    assert is_newer_version("0.1.121", "0.1.121") is False
    assert is_newer_version("0.1.120", "0.1.121") is False
    assert is_newer_version("v0.2.0-rc1", "0.1.121") is False


def test_checker_fetches_newer_release(mock: respx.MockRouter) -> None:
    mock.get(RELEASES_API_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "tag_name": "v9.9.9",
                "html_url": "https://github.com/sinoop/iwanttowatch/releases/tag/v9.9.9",
                "draft": False,
                "prerelease": False,
            },
        )
    )
    checker = UpdateChecker()
    status = checker.check_now(current_version="0.1.121")
    assert status.enabled is True
    assert status.latest_version == "9.9.9"
    assert status.latest_release_url == "https://github.com/sinoop/iwanttowatch/releases/tag/v9.9.9"
    assert status.update_available is True
    assert status.checked_at is not None


def test_checker_ignores_prerelease_and_falls_back_on_url(mock: respx.MockRouter) -> None:
    mock.get(RELEASES_API_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "tag_name": "v9.9.9",
                "html_url": "https://github.com/sinoop/iwanttowatch/releases/tag/v9.9.9",
                "draft": False,
                "prerelease": True,
            },
        )
    )
    checker = UpdateChecker()
    status = checker.check_now(current_version="0.1.121")
    assert status.latest_version is None
    assert status.update_available is False

    mock.get(RELEASES_API_URL).mock(
        return_value=httpx.Response(
            200,
            json={"tag_name": "v9.9.9", "html_url": "javascript:alert(1)"},
        )
    )
    status = checker.check_now(current_version="0.1.121")
    assert status.latest_version == "9.9.9"
    assert status.latest_release_url == RELEASES_PAGE_URL
    assert status.update_available is True


def test_checker_fails_silently_on_http_or_network_error(mock: respx.MockRouter) -> None:
    mock.get(RELEASES_API_URL).mock(
        return_value=httpx.Response(403, json={"message": "rate limit"})
    )
    checker = UpdateChecker()
    status = checker.check_now(current_version="0.1.121")
    assert status.latest_version is None
    assert status.update_available is False
    assert status.checked_at is not None

    mock.get(RELEASES_API_URL).mock(side_effect=httpx.ConnectError("offline"))
    status = checker.check_now(current_version="0.1.121")
    assert status.latest_version is None
    assert status.update_available is False


def test_updates_endpoints_and_visibility(
    client: TestClient, mock: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("iwanttowatch.api.settings.__version__", "0.1.121")
    monkeypatch.setattr("iwanttowatch.updates.__version__", "0.1.121")
    route = mock.get(RELEASES_API_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "tag_name": "v0.1.130",
                "html_url": "https://github.com/sinoop/iwanttowatch/releases/tag/v0.1.130",
            },
        )
    )

    # Force a synchronous check as admin.
    checked = client.post("/api/v1/settings/updates/check")
    assert checked.status_code == 200
    body = checked.json()
    assert body["update_check_enabled"] is True
    assert body["latest_version"] == "0.1.130"
    assert (
        body["latest_release_url"] == "https://github.com/sinoop/iwanttowatch/releases/tag/v0.1.130"
    )
    assert body["update_available"] is True
    assert body["update_checked_at"] is not None
    assert route.call_count == 1

    # Non-admin household member also sees the update notice, but cannot toggle it.
    invite = client.post("/api/v1/invites", json={"name": "Sam"}).json()
    member = TestClient(client.app)
    res = member.post(
        f"/api/v1/invites/{invite['token']}/accept",
        json={
            "username": "sam",
            "display_name": "Sam",
            "password": "password1",
            "region": "IN",
        },
    )
    assert res.status_code == 201

    member_settings = member.get("/api/v1/settings").json()
    assert member_settings["update_check_enabled"] is True
    assert member_settings["latest_version"] == "0.1.130"
    assert member_settings["update_available"] is True

    assert member.put("/api/v1/settings/updates", json={"enabled": False}).status_code == 403
    assert member.post("/api/v1/settings/updates/check").status_code == 403

    # Admin turns update checks off -> hidden for everyone and no further GitHub calls.
    calls_before = route.call_count
    off = client.put("/api/v1/settings/updates", json={"enabled": False})
    assert off.status_code == 200
    off_body = off.json()
    assert off_body["update_check_enabled"] is False
    assert off_body["latest_version"] is None
    assert off_body["latest_release_url"] is None
    assert off_body["update_available"] is False

    assert member.get("/api/v1/settings").json()["update_available"] is False
    assert client.post("/api/v1/settings/updates/check").status_code == 200
    assert route.call_count == calls_before

    # Admin turns update checks back on -> checks immediately and restores notice.
    on = client.put("/api/v1/settings/updates", json={"enabled": True})
    assert on.status_code == 200
    assert on.json()["update_check_enabled"] is True
    assert on.json()["update_available"] is True
    assert on.json()["latest_version"] == "0.1.130"
    assert route.call_count == calls_before + 1
