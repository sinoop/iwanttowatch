"""Tests for Declutter Assistant: inspection, household protection, whitelisting, and deletion."""

from datetime import date, timedelta
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_imports import KEY
from test_jellyfin import API_KEY as JELLYFIN_API_KEY
from test_jellyfin import JELLYFIN, FakeJellyfin
from test_radarr import API_KEY, RADARR, FakeRadarr

from iwanttowatch.api.auth import hasher
from iwanttowatch.models import (
    Availability,
    LibraryItem,
    Recommendation,
    ShortlistItem,
    Title,
    User,
    UserTitle,
)


@pytest.fixture
def fake_radarr(mock: respx.MockRouter) -> FakeRadarr:
    fake = FakeRadarr()
    mock.route(host="radarr.test").mock(side_effect=fake)
    return fake


def _setup_radarr(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put(
        "/api/v1/settings/radarr",
        json={
            "url": RADARR,
            "api_key": API_KEY,
            "root_folder_path": "/data/movies/english",
        },
    )


def test_declutter_categories_and_protection(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)

    # Populate FakeRadarr with 4 movies with file sizes
    fake_radarr.movies[101] = {
        "id": 1,
        "title": "Disliked Movie",
        "tmdbId": 101,
        "year": 2021,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 15000000000,  # ~15 GB
    }
    fake_radarr.movies[102] = {
        "id": 2,
        "title": "Abandoned Movie",
        "tmdbId": 102,
        "year": 2022,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 10000000000,  # ~10 GB
    }
    fake_radarr.movies[103] = {
        "id": 3,
        "title": "Streamable Redundant Movie",
        "tmdbId": 103,
        "year": 2020,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 8000000000,  # ~8 GB
    }
    fake_radarr.movies[104] = {
        "id": 4,
        "title": "Low Match Movie",
        "tmdbId": 104,
        "year": 2023,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 12000000000,  # ~12 GB
    }

    app = client.app
    engine = app.state.engine  # type: ignore[attr-defined]

    with Session(engine) as session:
        admin_user = session.scalars(select(User).where(User.username == "riya")).one()
        member_user = User(
            username="anoop",
            display_name="Anoop Joy",
            password_hash="test",
            region="IN",
            languages=["en", "ml"],
        )
        session.add(member_user)
        session.flush()

        for tmdb_id, title_str in [
            (101, "Disliked Movie"),
            (102, "Abandoned Movie"),
            (103, "Streamable Redundant Movie"),
            (104, "Low Match Movie"),
        ]:
            session.merge(
                Title(
                    tmdb_id=tmdb_id,
                    title=title_str,
                    original_title=title_str,
                    original_language="en",
                    year=2022,
                    runtime=120,
                )
            )

        # 101: Disliked by admin
        session.merge(
            UserTitle(
                user_id=admin_user.id,
                tmdb_id=101,
                source="app",
                rating=2.0,
                reaction="disliked",
                watched=True,
            )
        )

        # 102: Abandoned by admin > 30 days ago
        session.merge(
            LibraryItem(
                user_id=admin_user.id,
                item_id="item-102",
                tmdb_id=102,
                name="Abandoned Movie",
                played=False,
                last_played=date.today() - timedelta(days=45),
            )
        )

        # 103: Watched by admin, available on Netflix (user subscription)
        session.merge(
            UserTitle(
                user_id=admin_user.id,
                tmdb_id=103,
                source="app",
                rating=6.0,
                watched=True,
            )
        )
        session.merge(
            Availability(
                tmdb_id=103,
                region="IN",
                offers=[{"provider_id": 8, "name": "Netflix", "kind": "flatrate"}],
            )
        )
        # Give admin a subscription to Netflix (provider 8)
        admin_user.subscriptions = [8]

        # 104: Unwatched, low recommendation score (20%)
        session.merge(
            Recommendation(
                user_id=admin_user.id,
                tmdb_id=104,
                score=0.20,
                rank=1,
                reasons=["Low affinity"],
            )
        )

        # Member protects 102 by shortlisting it!
        session.merge(
            ShortlistItem(
                user_id=member_user.id,
                tmdb_id=102,
            )
        )

        session.commit()

    # Call inspection endpoint
    res = client.get("/api/v1/library/declutter")
    assert res.status_code == 200
    data = res.json()
    assert data["radarr_configured"] is True
    assert data["total_candidates"] == 4
    assert data["protected_count"] == 1  # 102 is protected!

    by_tmdb = {item["tmdb_id"]: item for item in data["items"]}

    # Verify 101: disliked
    assert by_tmdb[101]["category"] == "disliked"
    assert by_tmdb[101]["is_protected"] is False
    assert any("Rated 2/10" in r for r in by_tmdb[101]["reasons"])

    # Verify 102: abandoned and PROTECTED by Anoop's shortlist
    assert by_tmdb[102]["category"] == "abandoned"
    assert by_tmdb[102]["is_protected"] is True
    assert any("Shortlisted by Anoop Joy" in pr for pr in by_tmdb[102]["protection_reasons"])

    # Verify 103: redundant streamable on Netflix
    assert by_tmdb[103]["category"] == "redundant_streamable"
    assert by_tmdb[103]["streaming_offers"] == ["Netflix"]

    # Verify 104: low match
    assert by_tmdb[104]["category"] == "low_match"
    assert by_tmdb[104]["match_pct"] == 20

    # Test category filter
    filtered = client.get("/api/v1/library/declutter?category=disliked")
    assert filtered.status_code == 200
    assert len(filtered.json()["items"]) == 1
    assert filtered.json()["items"][0]["tmdb_id"] == 101


def test_declutter_ignore_and_delete(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)

    fake_radarr.movies[201] = {
        "id": 10,
        "title": "To Delete Movie",
        "tmdbId": 201,
        "year": 2021,
        "hasFile": True,
        "sizeOnDisk": 14000000000,
    }

    app = client.app
    engine = app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        admin_user = session.scalars(select(User).where(User.username == "riya")).one()
        session.merge(
            Title(
                tmdb_id=201,
                title="To Delete Movie",
                original_title="To Delete Movie",
                original_language="en",
                year=2021,
            )
        )
        session.merge(
            UserTitle(
                user_id=admin_user.id,
                tmdb_id=201,
                source="app",
                rating=1.0,
                reaction="disliked",
            )
        )
        session.commit()

    # Initial inspection has 201
    insp1 = client.get("/api/v1/library/declutter")
    assert insp1.status_code == 200
    assert len(insp1.json()["items"]) == 1

    # Whitelist / ignore 201
    ign_res = client.post(
        "/api/v1/library/declutter/ignore", json={"tmdb_id": 201, "ignored": True}
    )
    assert ign_res.status_code == 200
    assert ign_res.json()["ignored"] is True

    # Now it is excluded from default inspection
    insp2 = client.get("/api/v1/library/declutter")
    assert insp2.status_code == 200
    assert len(insp2.json()["items"]) == 0

    # But included if include_ignored=true
    insp3 = client.get("/api/v1/library/declutter?include_ignored=true")
    assert insp3.status_code == 200
    assert len(insp3.json()["items"]) == 1
    assert insp3.json()["items"][0]["is_ignored"] is True

    # Filter by category=whitelisted or whitelist=only
    insp_wl = client.get("/api/v1/library/declutter?category=whitelisted")
    assert insp_wl.status_code == 200
    assert len(insp_wl.json()["items"]) == 1
    assert insp_wl.json()["items"][0]["tmdb_id"] == 201

    insp_wl2 = client.get("/api/v1/library/declutter?whitelist=only")
    assert insp_wl2.status_code == 200
    assert len(insp_wl2.json()["items"]) == 1
    assert insp_wl2.json()["items"][0]["tmdb_id"] == 201
    assert insp_wl2.json()["categories_summary"]["whitelisted"]["count"] == 1

    insp_all = client.get("/api/v1/library/declutter?whitelist=all")
    assert insp_all.status_code == 200
    assert len(insp_all.json()["items"]) == 1

    # Un-ignore
    client.post("/api/v1/library/declutter/ignore", json={"tmdb_id": 201, "ignored": False})

    # Delete 201 via Radarr
    del_res = client.post(
        "/api/v1/library/declutter/delete",
        json={"tmdb_ids": [201], "delete_files": True},
    )
    assert del_res.status_code == 200
    del_data = del_res.json()
    assert del_data["deleted_count"] == 1
    assert del_data["freed_bytes"] == 14000000000

    # Verify movie is deleted from FakeRadarr
    assert 201 not in fake_radarr.movies

    # Verify that once deleted from Radarr, it no longer appears in Declutter candidates
    insp_after_delete = client.get("/api/v1/library/declutter")
    assert insp_after_delete.status_code == 200
    assert not any(item["tmdb_id"] == 201 for item in insp_after_delete.json()["items"])


def test_declutter_low_quality_cam_and_sub_720p(
    client: TestClient, fake_radarr: FakeRadarr
) -> None:
    _setup_radarr(client)

    # 1. CAM release
    fake_radarr.movies[301] = {
        "id": 31,
        "title": "Gladiator II",
        "tmdbId": 301,
        "year": 2024,
        "hasFile": True,
        "sizeOnDisk": 2500000000,
        "movieFile": {
            "quality": {
                "quality": {
                    "id": 1,
                    "name": "CAM",
                    "source": "cam",
                    "resolution": 720,
                }
            },
            "relativePath": "Gladiator.II.2024.HDCAM.x264.mkv",
        },
    }

    # 2. Sub-720p release (e.g. 480p DVD)
    fake_radarr.movies[302] = {
        "id": 32,
        "title": "Old Movie",
        "tmdbId": 302,
        "year": 1999,
        "hasFile": True,
        "sizeOnDisk": 1200000000,
        "movieFile": {
            "quality": {"quality": {"id": 5, "name": "DVD", "resolution": 480}},
            "mediaInfo": {"height": 480, "width": 720},
            "relativePath": "Old.Movie.1999.DVDRip.x264.mkv",
        },
    }

    # 3. Deleted/0B movie in Radarr: hasFile=False, sizeOnDisk=0
    fake_radarr.movies[303] = {
        "id": 33,
        "title": "Deleted Ghost Movie",
        "tmdbId": 303,
        "year": 2020,
        "hasFile": False,
        "sizeOnDisk": 0,
    }

    insp = client.get("/api/v1/library/declutter")
    assert insp.status_code == 200
    items = insp.json()["items"]
    by_tmdb = {item["tmdb_id"]: item for item in items}

    # 303 must NOT be displayed because it has 0B / no file
    assert 303 not in by_tmdb

    # 301 is classified as low_quality
    assert 301 in by_tmdb
    assert by_tmdb[301]["category"] == "low_quality"
    assert any("CAM" in r for r in by_tmdb[301]["reasons"])

    # 302 is classified as low_quality
    assert 302 in by_tmdb
    assert by_tmdb[302]["category"] == "low_quality"
    assert any("Sub-HD" in r or "480p" in r for r in by_tmdb[302]["reasons"])

    # Filter by category=low_quality
    filtered = client.get("/api/v1/library/declutter?category=low_quality")
    assert filtered.status_code == 200
    filtered_items = filtered.json()["items"]
    assert {it["tmdb_id"] for it in filtered_items} == {301, 302}


def test_declutter_unplayable_in_jellyfin(
    client: TestClient, fake_radarr: FakeRadarr, mock: respx.MockRouter
) -> None:
    _setup_radarr(client)

    # Mock Jellyfin
    fake_jf = FakeJellyfin()
    mock.route(host="jellyfin.test").mock(side_effect=fake_jf)

    # Configure Jellyfin in Settings
    client.put(
        "/api/v1/settings/jellyfin",
        json={"url": JELLYFIN, "api_key": JELLYFIN_API_KEY},
    )

    # Movie 301: Present in Radarr and present in Jellyfin (normal, not unplayable)
    fake_radarr.movies[301] = {
        "id": 31,
        "title": "Playable In Jellyfin",
        "tmdbId": 301,
        "year": 2020,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 10000000000,
    }
    # Movie 302: Present in Radarr but 0 bytes on disk (not downloaded / unplayable)
    fake_radarr.movies[302] = {
        "id": 32,
        "title": "Zero Byte Movie",
        "tmdbId": 302,
        "year": 2021,
        "hasFile": False,
        "monitored": True,
        "sizeOnDisk": 0,
    }
    # Movie 303: Present in Radarr with non-zero disk occupied (16 GB), but missing from Jellyfin!
    fake_radarr.movies[303] = {
        "id": 33,
        "title": "Corrupt Unplayable File",
        "tmdbId": 303,
        "year": 2022,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 16000000000,  # ~16 GB
    }

    app = client.app
    engine = app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        admin_user = session.scalars(select(User).where(User.username == "riya")).one()
        member_user = User(
            username="anoop2",
            display_name="Anoop Joy",
            password_hash="test",
            region="IN",
            languages=["en"],
        )
        session.add(member_user)
        session.flush()
        member_user_id = member_user.id

        session.merge(
            Title(
                tmdb_id=303,
                title="Corrupt Unplayable File",
                original_title="Corrupt Unplayable File",
                original_language="en",
                year=2022,
                runtime=110,
            )
        )

        # Add 301 to Jellyfin library
        session.merge(
            LibraryItem(
                user_id=admin_user.id,
                item_id="jf-301",
                tmdb_id=301,
                name="Playable In Jellyfin",
                played=False,
            )
        )
        session.commit()

    # Call inspection endpoint
    res = client.get("/api/v1/library/declutter")
    assert res.status_code == 200
    data = res.json()
    assert data["radarr_configured"] is True
    assert data["jellyfin_configured"] is True

    # 303 must be detected as unplayable candidate!
    items = data["items"]
    by_tmdb = {item["tmdb_id"]: item for item in items}
    assert 303 in by_tmdb
    assert by_tmdb[303]["category"] == "unplayable"
    assert by_tmdb[303]["title"] == "Corrupt Unplayable File"
    assert by_tmdb[303]["size_bytes"] == 16000000000
    assert by_tmdb[303]["size_formatted"] == "14.9 GB"
    assert any("not found in Jellyfin" in r for r in by_tmdb[303]["reasons"])
    assert by_tmdb[303]["is_protected"] is False

    # 301 is playable in Jellyfin, and not disliked/abandoned/etc., so not a declutter candidate
    assert 301 not in by_tmdb
    # 302 has 0 bytes on disk, so not an unplayable candidate
    assert 302 not in by_tmdb

    # Summary check
    assert data["categories_summary"]["unplayable"]["count"] == 1
    assert data["categories_summary"]["unplayable"]["bytes"] == 16000000000
    assert data["categories_summary"]["unplayable"]["formatted"] == "14.9 GB"

    # Filter to unplayable category
    unplayable_res = client.get("/api/v1/library/declutter?category=unplayable")
    assert unplayable_res.status_code == 200
    unplayable_data = unplayable_res.json()
    assert len(unplayable_data["items"]) == 1
    assert unplayable_data["items"][0]["tmdb_id"] == 303

    # Household protection on unplayable movie
    with Session(engine) as session:
        session.merge(ShortlistItem(user_id=member_user_id, tmdb_id=303))
        session.commit()

    prot_res = client.get("/api/v1/library/declutter?category=unplayable")
    assert prot_res.status_code == 200
    prot_item = prot_res.json()["items"][0]
    assert prot_item["is_protected"] is True
    assert any("Shortlisted by Anoop Joy" in pr for pr in prot_item["protection_reasons"])

    # Delete 303 from Radarr and disk
    del_res = client.post(
        "/api/v1/library/declutter/delete",
        json={"tmdb_ids": [303], "delete_files": True},
    )
    assert del_res.status_code == 200
    del_data = del_res.json()
    assert del_data["deleted_count"] == 1
    assert del_data["freed_bytes"] == 16000000000
    assert 303 not in fake_radarr.movies


def test_declutter_jellyfin_unmatched_items_self_heal_and_not_unplayable(
    client: TestClient, fake_radarr: FakeRadarr, mock: respx.MockRouter
) -> None:
    _setup_radarr(client)

    # Mock Jellyfin
    fake_jf = FakeJellyfin()
    mock.route(host="jellyfin.test").mock(side_effect=fake_jf)
    client.put(
        "/api/v1/settings/jellyfin",
        json={"url": JELLYFIN, "api_key": JELLYFIN_API_KEY},
    )

    # Radarr has 4 movies with files on disk:
    # 304: "Enola Holmes" (2020)
    fake_radarr.movies[304] = {
        "id": 41,
        "title": "Enola Holmes",
        "tmdbId": 304,
        "year": 2020,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 10000000000,
    }
    # 305: "Knives Out" (2019)
    fake_radarr.movies[305] = {
        "id": 42,
        "title": "Knives Out",
        "tmdbId": 305,
        "year": 2019,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 8000000000,
    }
    # 306: "Live Free or Die Hard" (2007)
    fake_radarr.movies[306] = {
        "id": 43,
        "title": "Live Free or Die Hard",
        "tmdbId": 306,
        "year": 2007,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 12000000000,
    }
    # 307: Truly missing / corrupt movie (not in Jellyfin at all)
    fake_radarr.movies[307] = {
        "id": 44,
        "title": "Truly Missing Film",
        "tmdbId": 307,
        "year": 2023,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 15000000000,
    }

    app = client.app
    engine = app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        admin_user = session.scalars(select(User).where(User.username == "riya")).one()
        admin_id = admin_user.id

        session.merge(
            Title(
                tmdb_id=304,
                title="Enola Holmes",
                original_title="Enola Holmes",
                original_language="en",
                year=2020,
                runtime=123,
            )
        )
        session.merge(
            Title(
                tmdb_id=305,
                title="Knives Out",
                original_title="Knives Out",
                original_language="en",
                year=2019,
                runtime=130,
            )
        )
        session.merge(
            Title(
                tmdb_id=306,
                title="Live Free or Die Hard",
                original_title="Live Free or Die Hard",
                original_language="en",
                year=2007,
                runtime=128,
                alternative_titles=["Die Hard 4.0", "Die Hard 4"],
            )
        )
        session.merge(
            Title(
                tmdb_id=307,
                title="Truly Missing Film",
                original_title="Truly Missing Film",
                original_language="en",
                year=2023,
                runtime=95,
            )
        )

        # In Jellyfin, items are present but were previously stored with tmdb_id = None
        # 1. Enola Holmes (clean title + year)
        session.merge(
            LibraryItem(
                user_id=admin_id,
                item_id="jf-304",
                tmdb_id=None,
                name="Enola Holmes (2020)",
                year=2020,
                played=True,
                last_played=date(2026, 10, 1),
            )
        )
        # 2. Knives Out (scene-release filename with dots and year tags)
        session.merge(
            LibraryItem(
                user_id=admin_id,
                item_id="jf-305",
                tmdb_id=None,
                name="Knives.Out.2019.1080p.BluRay.x264",
                year=None,
                played=False,
            )
        )
        # 3. Die Hard 4.0 (matched via alternative titles on Title model)
        session.merge(
            LibraryItem(
                user_id=admin_id,
                item_id="jf-306",
                tmdb_id=None,
                name="Die Hard 4.0",
                year=2007,
                played=False,
            )
        )
        session.commit()

    # Call declutter inspection
    res = client.get("/api/v1/library/declutter")
    assert res.status_code == 200
    data = res.json()

    candidates = {item["tmdb_id"]: item for item in data["items"]}

    # Only 307 (truly missing) should be flagged as unplayable!
    assert 307 in candidates
    assert candidates[307]["category"] == "unplayable"

    # 304, 305, 306 are in Jellyfin and must NOT be marked unplayable
    assert 304 not in candidates
    assert 305 not in candidates
    assert 306 not in candidates

    # Verify self-healing in database: LibraryItem records now have tmdb_id populated
    with Session(engine) as session:
        li_304 = session.scalar(select(LibraryItem).where(LibraryItem.item_id == "jf-304"))
        assert li_304 is not None
        assert li_304.tmdb_id == 304

        li_305 = session.scalar(select(LibraryItem).where(LibraryItem.item_id == "jf-305"))
        assert li_305 is not None
        assert li_305.tmdb_id == 305

        li_306 = session.scalar(select(LibraryItem).where(LibraryItem.item_id == "jf-306"))
        assert li_306 is not None
        assert li_306.tmdb_id == 306

        # Also verify UserTitle merged for played item 304
        ut_304 = session.scalar(
            select(UserTitle).where(
                UserTitle.user_id == admin_id,
                UserTitle.tmdb_id == 304,
                UserTitle.source == "jellyfin",
            )
        )
        assert ut_304 is not None
        assert ut_304.watched is True


def test_declutter_combinable_categories(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)

    # 401: CAM release AND Low Match (<35%)
    fake_radarr.movies[401] = {
        "id": 41,
        "title": "Low Quality Low Match Movie",
        "tmdbId": 401,
        "year": 2024,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 2000000000,
        "movieFile": {
            "quality": {"quality": {"id": 1, "name": "CAM", "resolution": 720}},
            "relativePath": "Movie.401.CAM.mkv",
        },
    }

    # 402: Low Quality only (480p DVD)
    fake_radarr.movies[402] = {
        "id": 42,
        "title": "Low Quality Only Movie",
        "tmdbId": 402,
        "year": 2005,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 1500000000,
        "movieFile": {
            "quality": {"quality": {"id": 5, "name": "DVD", "resolution": 480}},
            "mediaInfo": {"height": 480},
            "relativePath": "Movie.402.DVDRip.mkv",
        },
    }

    # 403: Low Match only (1080p, predicted score 20%)
    fake_radarr.movies[403] = {
        "id": 43,
        "title": "Low Match Only Movie",
        "tmdbId": 403,
        "year": 2022,
        "hasFile": True,
        "monitored": True,
        "sizeOnDisk": 8000000000,
        "movieFile": {
            "quality": {"quality": {"id": 8, "name": "Bluray-1080p", "resolution": 1080}},
            "mediaInfo": {"height": 1080},
            "relativePath": "Movie.403.1080p.mkv",
        },
    }

    app = client.app
    engine = app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        admin_user = session.scalars(select(User).where(User.username == "riya")).one()
        for tmdb_id, title in [
            (401, "Low Quality Low Match Movie"),
            (402, "Low Quality Only Movie"),
            (403, "Low Match Only Movie"),
        ]:
            session.merge(
                Title(
                    tmdb_id=tmdb_id,
                    title=title,
                    original_title=title,
                    original_language="en",
                    year=2022,
                )
            )

        # 401 has low recommendation score (15%)
        session.merge(
            Recommendation(
                user_id=admin_user.id,
                tmdb_id=401,
                score=0.15,
                rank=1,
            )
        )
        # 403 has low recommendation score (20%)
        session.merge(
            Recommendation(
                user_id=admin_user.id,
                tmdb_id=403,
                score=0.20,
                rank=2,
            )
        )
        # 402 has high score (80%) so it is NOT low_match
        session.merge(
            Recommendation(
                user_id=admin_user.id,
                tmdb_id=402,
                score=0.80,
                rank=3,
            )
        )
        session.commit()

    # 1. Unfiltered inspection: all 3 movies returned
    res = client.get("/api/v1/library/declutter")
    assert res.status_code == 200
    data = res.json()
    items_by_tmdb = {item["tmdb_id"]: item for item in data["items"]}
    assert 401 in items_by_tmdb
    assert 402 in items_by_tmdb
    assert 403 in items_by_tmdb

    # Movie 401 qualifies under both low_quality and low_match
    assert "low_quality" in items_by_tmdb[401]["categories"]
    assert "low_match" in items_by_tmdb[401]["categories"]
    assert items_by_tmdb[402]["categories"] == ["low_quality"]
    assert items_by_tmdb[403]["categories"] == ["low_match"]

    # Categories summary counts accurately reflect multi-category memberships
    assert data["categories_summary"]["low_quality"]["count"] == 2  # 401 + 402
    assert data["categories_summary"]["low_match"]["count"] == 2  # 401 + 403

    # 2. Combined filter with mode="all" (AND): Low Quality AND Low Match
    both_all = client.get(
        "/api/v1/library/declutter?category=low_quality,low_match&categories_mode=all"
    )
    assert both_all.status_code == 200
    both_all_items = both_all.json()["items"]
    assert len(both_all_items) == 1
    assert both_all_items[0]["tmdb_id"] == 401

    # 3. Combined filter with mode="any" (OR): Low Quality OR Low Match
    both_any = client.get(
        "/api/v1/library/declutter?category=low_quality,low_match&categories_mode=any"
    )
    assert both_any.status_code == 200
    both_any_items = both_any.json()["items"]
    assert len(both_any_items) == 3
    assert {it["tmdb_id"] for it in both_any_items} == {401, 402, 403}

    # 4. Filter by single category: low_match finds both 401 and 403
    match_only = client.get("/api/v1/library/declutter?category=low_match")
    assert match_only.status_code == 200
    assert {it["tmdb_id"] for it in match_only.json()["items"]} == {401, 403}

    # 5. Filter by single category: low_quality finds both 401 and 402
    qual_only = client.get("/api/v1/library/declutter?category=low_quality")
    assert qual_only.status_code == 200
    assert {it["tmdb_id"] for it in qual_only.json()["items"]} == {401, 402}


def test_declutter_low_interest_candidates(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)

    fake_radarr.movies = {
        501: {
            "id": 51,
            "tmdbId": 501,
            "title": "Mediocre Film",
            "year": 2021,
            "hasFile": True,
            "sizeOnDisk": 2_000_000_000,
        },
        502: {
            "id": 52,
            "tmdbId": 502,
            "title": "Luke-warm Unwatched",
            "year": 2022,
            "hasFile": True,
            "sizeOnDisk": 2_000_000_000,
        },
    }

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add_all(
            [
                Title(
                    tmdb_id=501,
                    title="Mediocre Film",
                    original_title="Mediocre Film",
                    original_language="en",
                    year=2021,
                ),
                Title(
                    tmdb_id=502,
                    title="Luke-warm Unwatched",
                    original_title="Luke-warm Unwatched",
                    original_language="en",
                    year=2022,
                ),
            ]
        )
        session.flush()
        session.add_all(
            [
                UserTitle(
                    user_id=1,
                    tmdb_id=501,
                    source="app",
                    watched=True,
                    rating=5.5,
                ),
                Recommendation(user_id=1, tmdb_id=502, score=0.42, rank=1, reasons=["Low match"]),
            ]
        )
        session.commit()

    res = client.get("/api/v1/library/declutter?category=low_interest")
    assert res.status_code == 200
    ids = {it["tmdb_id"] for it in res.json()["items"]}
    assert ids == {501, 502}


def test_declutter_marked_for_deletion(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)
    # Nothing but marks makes these candidates: no ratings, feedback, or recommendations.
    for tmdb_id, movie_id in ((301, 30), (302, 31)):
        fake_radarr.movies[tmdb_id] = {
            "id": movie_id,
            "title": f"Movie {tmdb_id}",
            "tmdbId": tmdb_id,
            "year": 2020,
            "hasFile": True,
            "sizeOnDisk": 2_000_000_000,
        }
    assert client.get("/api/v1/library/declutter").json()["items"] == []
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        session.add(User(id=2, username="anu", display_name="Anu", region="IN",
                         password_hash=hasher.hash("password1")))  # fmt: skip
        session.commit()

    def login(username: str) -> None:
        client.post("/api/v1/auth/login", json={"username": username, "password": "password1"})

    def mark(tmdb_id: int, marked: bool = True, **extra: bool) -> Any:
        body = {"tmdb_id": tmdb_id, "marked": marked, **extra}
        return client.post("/api/v1/library/declutter/mark", json=body)

    def marked_by() -> dict[int, list[str]]:
        items = client.get("/api/v1/library/declutter?category=marked").json()["items"]
        return {i["tmdb_id"]: i["marked_by"] for i in items}

    # A household member marks films for an admin to review, and finds them on My Taste.
    login("anu")
    client.put("/api/v1/titles/301/reaction", json={"reaction": "disliked"})
    client.put("/api/v1/titles/201/reaction", json={"reaction": "liked"})
    client.put("/api/v1/titles/302/reaction", json={"reaction": "loved"})
    assert mark(301).json() == {"tmdb_ids": [301]}
    assert mark(302).json() == {"tmdb_ids": [301, 302]}
    ratings = client.get("/api/v1/ratings?marked=true").json()
    assert [r["tmdb_id"] for r in ratings["items"]] == [302, 301]
    assert ratings["marked_count"] == 2
    assert mark(301, False, for_everyone=True).status_code == 403
    assert client.get("/api/v1/library/declutter").status_code == 403

    # The admin sees who marked each film; their own marks are theirs alone.
    login("riya")
    assert client.get("/api/v1/library/declutter/marked").json() == {"tmdb_ids": []}
    assert marked_by() == {301: ["Anu"], 302: ["Anu"]}
    # Anu loves 302, but asking for its deletion means that doesn't protect it.
    insp = client.get("/api/v1/library/declutter?category=marked").json()
    assert [i["is_protected"] for i in insp["items"] if i["tmdb_id"] == 302] == [False]
    mark(301)
    assert marked_by() == {301: ["Anu", "Riya Menon"], 302: ["Anu"]}
    insp = client.get("/api/v1/library/declutter?category=marked").json()
    assert insp["categories_summary"]["marked"]["count"] == 2
    leon = next(i for i in insp["items"] if i["tmdb_id"] == 301)
    assert leon["categories"] == ["marked", "disliked"]
    assert leon["reasons"][0] == "Marked for deletion by Anu, Riya Menon"

    # Unmarking their own mark leaves Anu's request; unmarking for everyone turns it down.
    mark(301, False)
    assert marked_by() == {301: ["Anu"], 302: ["Anu"]}
    mark(301, False, for_everyone=True)
    assert marked_by() == {302: ["Anu"]}

    # Keeping a film clears its marks; a new mark takes it off the whitelist again.
    client.post("/api/v1/library/declutter/ignore", json={"tmdb_id": 302, "ignored": True})
    assert marked_by() == {}
    login("anu")
    mark(302)
    login("riya")
    insp = client.get("/api/v1/library/declutter?category=marked").json()
    assert [(i["tmdb_id"], i["is_ignored"]) for i in insp["items"]] == [(302, False)]

    # Deleting a film clears its marks.
    deleted = client.post("/api/v1/library/declutter/delete", json={"tmdb_ids": [302]})
    assert deleted.json()["deleted_count"] == 1
    login("anu")
    assert client.get("/api/v1/library/declutter/marked").json() == {"tmdb_ids": []}


def test_declutter_upgrade_in_radarr(client: TestClient, fake_radarr: FakeRadarr) -> None:
    _setup_radarr(client)
    # _setup_radarr configures quality_profile_id=1.
    # 601 is unmonitored and on a lower profile (9); 602 is already monitored on profile 1.
    fake_radarr.movies[601] = {
        "id": 61,
        "title": "Low Quality Classic",
        "tmdbId": 601,
        "year": 1995,
        "hasFile": True,
        "monitored": False,
        "qualityProfileId": 9,
        "sizeOnDisk": 700_000_000,
    }
    fake_radarr.movies[602] = {
        "id": 62,
        "title": "CAM Release",
        "tmdbId": 602,
        "year": 2025,
        "hasFile": True,
        "monitored": True,
        "qualityProfileId": 1,
        "sizeOnDisk": 900_000_000,
    }

    res = client.post(
        "/api/v1/library/declutter/upgrade",
        json={"tmdb_ids": [601, 602, 999]},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["success"] is False  # 999 was not found in Radarr
    assert body["upgraded_count"] == 2
    assert body["updated_profile_count"] == 1
    assert body["failed_count"] == 1
    assert len(body["errors"]) == 1

    # 601 should now be monitored and switched to configured qualityProfileId=1.
    assert fake_radarr.movies[601]["monitored"] is True
    assert fake_radarr.movies[601]["qualityProfileId"] == 1
    # A single MoviesSearch command should have been triggered for both movie IDs.
    assert fake_radarr.commands == [{"name": "MoviesSearch", "movieIds": [61, 62]}]

    # Keeping existing quality profile when use_configured_profile=False leaves profile untouched.
    fake_radarr.commands.clear()
    fake_radarr.movies[601]["qualityProfileId"] = 7
    res2 = client.post(
        "/api/v1/library/declutter/upgrade",
        json={"tmdb_ids": [601], "use_configured_profile": False},
    )
    assert res2.status_code == 200
    assert res2.json()["success"] is True
    assert res2.json()["updated_profile_count"] == 0
    assert fake_radarr.movies[601]["qualityProfileId"] == 7
    assert fake_radarr.commands == [{"name": "MoviesSearch", "movieIds": [61]}]
