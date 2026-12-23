import hashlib
from datetime import date

import pytest
import respx
import test_imports
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_imports import KEY

from iwanttowatch.api import integrations
from iwanttowatch.models import (
    Availability,
    LibraryItem,
    Recommendation,
    ShortlistItem,
    Title,
    User,
    UserTitle,
    set_setting,
)


def test_title_series_order_enrichment_backfill_and_caching(
    client: TestClient, mock: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    hp_coll = {"id": 1241, "name": "Harry Potter Collection"}
    monkeypatch.setitem(
        test_imports.MOVIES,
        671,
        {
            "title": "Harry Potter and the Philosopher's Stone",
            "original_title": "Harry Potter and the Philosopher's Stone",
            "lang": "en",
            "date": "2001-11-16",
            "imdb": "tt0241527",
            "certs": {"IN": "U", "US": "PG"},
            "belongs_to_collection": hp_coll,
        },
    )
    monkeypatch.setitem(
        test_imports.MOVIES,
        9990,
        {
            "title": "Standalone Film",
            "original_title": "Standalone Film",
            "lang": "en",
            "date": "2020-05-01",
            "imdb": None,
            "certs": {"IN": "U", "US": "PG"},
            "belongs_to_collection": None,
        },
    )
    # Return parts intentionally out of release order, including an undated future entry.
    monkeypatch.setitem(
        test_imports.COLLECTIONS,
        1241,
        {
            "id": 1241,
            "name": "Harry Potter Collection",
            "overview": "The magical Wizarding World film series.",
            "poster_path": "/hp-coll.jpg",
            "backdrop_path": "/hp-coll-bg.jpg",
            "parts": [
                {
                    "id": 673,
                    "title": "Harry Potter and the Prisoner of Azkaban",
                    "original_title": "Harry Potter and the Prisoner of Azkaban",
                    "original_language": "en",
                    "release_date": "2004-05-31",
                    "poster_path": "/673.jpg",
                    "vote_average": 8.0,
                },
                {
                    "id": 679,
                    "title": "Harry Potter: Untitled Reunion",
                    "original_title": "Harry Potter: Untitled Reunion",
                    "original_language": "en",
                    "release_date": "",
                    "poster_path": None,
                    "vote_average": 0.0,
                },
                {
                    "id": 671,
                    "title": "Harry Potter and the Philosopher's Stone",
                    "original_title": "Harry Potter and the Philosopher's Stone",
                    "original_language": "en",
                    "release_date": "2001-11-16",
                    "poster_path": "/671.jpg",
                    "vote_average": 7.9,
                },
                {
                    "id": 672,
                    "title": "Harry Potter and the Chamber of Secrets",
                    "original_title": "Harry Potter and the Chamber of Secrets",
                    "original_language": "en",
                    "release_date": "2002-11-13",
                    "poster_path": "/672.jpg",
                    "vote_average": 7.7,
                },
            ],
        },
    )

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # First check TitleDetail returns collection metadata.
    detail = client.get("/api/v1/titles/671").json()
    assert detail["collection"] == {"id": 1241, "name": "Harry Potter Collection"}

    # Standalone movie has collection=None and empty series response.
    standalone_detail = client.get("/api/v1/titles/9990").json()
    assert standalone_detail["collection"] is None
    assert client.get("/api/v1/titles/9990/series").json() == {
        "collection_id": None,
        "name": None,
        "overview": None,
        "poster_path": None,
        "backdrop_path": None,
        "parts": [],
    }

    # Enrich local DB state for the series parts (watched, shortlisted, Jellyfin, match, IMDb, streaming).
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        user = session.scalar(select(User))
        assert user is not None
        user.subscriptions = [8]
        session.add(
            Title(
                tmdb_id=672,
                title="Harry Potter and the Chamber of Secrets",
                original_title="Harry Potter and the Chamber of Secrets",
                original_language="en",
                release_date=date(2002, 11, 13),
                year=2002,
                imdb_id="tt0295297",
                imdb_rating=7.4,
                imdb_votes=700000,
                collection_id=1241,
                collection_name="Harry Potter Collection",
            )
        )
        session.add(
            Title(
                tmdb_id=673,
                title="Harry Potter and the Prisoner of Azkaban",
                original_title="Harry Potter and the Prisoner of Azkaban",
                original_language="en",
                release_date=date(2004, 5, 31),
                year=2004,
                vote_average=8.0,
                collection_id=1241,
                collection_name="Harry Potter Collection",
            )
        )
        session.flush()
        session.add(
            UserTitle(
                user_id=user.id,
                tmdb_id=671,
                source="app",
                rating=9.5,
                watched=True,
                reaction="loved",
            )
        )
        session.add(ShortlistItem(user_id=user.id, tmdb_id=672))
        session.add(LibraryItem(user_id=user.id, item_id="jf672", tmdb_id=672, name="HP2"))
        session.add(Recommendation(user_id=user.id, tmdb_id=671, score=0.92, rank=1, reasons=[]))
        session.add(Recommendation(user_id=user.id, tmdb_id=672, score=0.88, rank=2, reasons=[]))
        session.add(
            Availability(
                tmdb_id=673,
                region=user.region,
                offers=[
                    {
                        "provider_id": 8,
                        "name": "Netflix",
                        "logo_path": "/netflix.jpg",
                        "kind": "flatrate",
                    }
                ],
            )
        )
        # Simulate legacy cached Title row with collection_id=None to verify backfill.
        stored_671 = session.get(Title, 671)
        assert stored_671 is not None
        stored_671.collection_id = None
        stored_671.collection_name = None
        session.commit()

    res = client.get("/api/v1/titles/671/series")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["collection_id"] == 1241
    assert body["name"] == "Harry Potter Collection"
    assert body["overview"] == "The magical Wizarding World film series."
    assert [p["tmdb_id"] for p in body["parts"]] == [671, 672, 673, 679]

    p1, p2, p3, p4 = body["parts"]
    assert p1["is_current"] is True
    assert p1["seen"]["reaction"] == "loved"
    # Watched films omit match percentage.
    assert p1["match"] is None

    assert p2["is_current"] is False
    assert p2["shortlisted"] is True
    assert p2["on_jellyfin"] is True
    assert p2["match"] == 88
    assert p2["imdb"]["rating"] == 7.4

    assert p3["streaming_services"] == ["Netflix"]
    assert p3["vote_average"] == 8.0

    assert p4["year"] is None
    assert p4["vote_average"] is None

    collection_calls_before = sum(
        1 for call in mock.calls if call.request.url.path.endswith("/collection/1241")
    )
    assert collection_calls_before == 1

    # Repeat call hits the 7-day ApiCache instead of calling TMDb again.
    assert client.get("/api/v1/titles/671/series").status_code == 200
    collection_calls_after = sum(
        1 for call in mock.calls if call.request.url.path.endswith("/collection/1241")
    )
    assert collection_calls_after == 1

    # Home Assistant integration endpoint returns the same series payload.
    with Session(engine) as session:
        set_setting(session, integrations.KEY_SETTING, hashlib.sha256(b"ha-series-key").hexdigest())
        session.commit()
    ha_res = client.get(
        "/api/v1/integrations/home-assistant/titles/671/series",
        headers={"Authorization": "Bearer ha-series-key"},
    )
    assert ha_res.status_code == 200, ha_res.text
    assert [p["tmdb_id"] for p in ha_res.json()["parts"]] == [671, 672, 673, 679]


def test_title_series_filters_by_child_certificate(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    hp_coll = {"id": 1241, "name": "Harry Potter Collection"}
    monkeypatch.setitem(
        test_imports.MOVIES,
        671,
        {
            "title": "Harry Potter 1",
            "original_title": "Harry Potter 1",
            "lang": "en",
            "date": "2001-11-16",
            "imdb": "tt0241527",
            "certs": {"IN": "U", "US": "PG"},
            "belongs_to_collection": hp_coll,
        },
    )
    monkeypatch.setitem(
        test_imports.MOVIES,
        674,
        {
            "title": "Harry Potter 4",
            "original_title": "Harry Potter 4",
            "lang": "en",
            "date": "2005-11-16",
            "imdb": "tt0330373",
            "certs": {"IN": "A", "US": "R"},
            "belongs_to_collection": hp_coll,
        },
    )
    monkeypatch.setitem(
        test_imports.COLLECTIONS,
        1241,
        {
            "id": 1241,
            "name": "Harry Potter Collection",
            "parts": [
                {
                    "id": 671,
                    "title": "Harry Potter 1",
                    "original_language": "en",
                    "release_date": "2001-11-16",
                },
                {
                    "id": 674,
                    "title": "Harry Potter 4",
                    "original_language": "en",
                    "release_date": "2005-11-16",
                },
            ],
        },
    )

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # Create and switch to a young child profile restricted to U / G certificates.
    child = client.post(
        "/api/v1/children",
        json={"name": "Kiddo", "birth_year": date.today().year - 5},
    ).json()
    assert client.post(f"/api/v1/children/{child['id']}/switch").status_code == 200

    res = client.get("/api/v1/titles/671/series")
    assert res.status_code == 200, res.text
    assert [p["tmdb_id"] for p in res.json()["parts"]] == [671]
