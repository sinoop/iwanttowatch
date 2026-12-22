from fastapi.testclient import TestClient
from pytest import MonkeyPatch
from sqlalchemy.orm import Session
from test_imports import KEY

from iwanttowatch import radarr
from iwanttowatch.models import GroupShortlistItem, ShortlistItem, Title, set_setting


def _add_title(client: TestClient, tmdb_id: int) -> None:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        if session.get(Title, tmdb_id) is None:
            session.add(
                Title(
                    tmdb_id=tmdb_id,
                    title=f"Film {tmdb_id}",
                    original_title=f"Film {tmdb_id}",
                    original_language="en",
                    year=2022,
                    genres=["Drama"],
                    keywords=[],
                )
            )
            session.commit()


def test_batch_reaction_updates_multiple_titles_and_preserves_notes(client: TestClient) -> None:
    _add_title(client, 901)
    _add_title(client, 902)
    _add_title(client, 903)

    # Seed an existing reaction with tags and note on 901
    res = client.put(
        "/api/v1/titles/901/reaction",
        json={"reaction": "liked", "tags": ["great_story"], "note": "Keep this note"},
    )
    assert res.status_code == 200

    # Batch rate 901 (same positive polarity), 902, 903 as loved
    batch = client.post(
        "/api/v1/titles/batch/reaction",
        json={"tmdb_ids": [901, 902, 903, 902], "reaction": "loved"},
    )
    assert batch.status_code == 200, batch.text
    assert batch.json() == {"updated_count": 3, "failed_count": 0, "errors": []}

    r901 = client.get("/api/v1/titles/901/reaction").json()
    assert r901["reaction"] == "loved"
    assert r901["tags"] == ["great_story"]
    assert r901["note"] == "Keep this note"

    r902 = client.get("/api/v1/titles/902/reaction").json()
    assert r902["reaction"] == "loved"
    assert r902["watched"] is True

    # Flipping polarity to disliked clears positive tags on 901
    flip = client.post(
        "/api/v1/titles/batch/reaction",
        json={"tmdb_ids": [901], "reaction": "disliked"},
    )
    assert flip.status_code == 200
    assert client.get("/api/v1/titles/901/reaction").json()["tags"] == []


def test_batch_declutter_mark_and_unmark(client: TestClient) -> None:
    _add_title(client, 911)
    _add_title(client, 912)

    mark = client.post(
        "/api/v1/library/declutter/mark-batch",
        json={"tmdb_ids": [911, 912, 911], "marked": True},
    )
    assert mark.status_code == 200, mark.text
    assert mark.json() == {"tmdb_ids": [911, 912]}

    unmark = client.post(
        "/api/v1/library/declutter/mark-batch",
        json={"tmdb_ids": [911], "marked": False},
    )
    assert unmark.status_code == 200, unmark.text
    assert unmark.json() == {"tmdb_ids": [912]}


def test_batch_shortlist_user_and_group(client: TestClient) -> None:
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    _add_title(client, 921)
    _add_title(client, 922)

    add_user = client.post(
        "/api/v1/titles/batch/shortlist",
        json={"tmdb_ids": [921, 922], "save": True, "scope": "user"},
    )
    assert add_user.status_code == 200, add_user.text
    assert add_user.json() == {"updated_count": 2, "failed_count": 0, "errors": []}

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.get(ShortlistItem, (1, 921)) is not None
        assert session.get(ShortlistItem, (1, 922)) is not None

    rem_user = client.post(
        "/api/v1/titles/batch/shortlist",
        json={"tmdb_ids": [921], "save": False, "scope": "user"},
    )
    assert rem_user.status_code == 200
    assert rem_user.json()["updated_count"] == 1

    add_group = client.post(
        "/api/v1/titles/batch/shortlist",
        json={"tmdb_ids": [921, 922], "save": True, "scope": "group"},
    )
    assert add_group.status_code == 200
    assert add_group.json() == {"updated_count": 2, "failed_count": 0, "errors": []}

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.get(GroupShortlistItem, 921) is not None
        assert session.get(GroupShortlistItem, 922) is not None

    rem_group = client.post(
        "/api/v1/titles/batch/shortlist",
        json={"tmdb_ids": [921, 922], "save": False, "scope": "group"},
    )
    assert rem_group.status_code == 200
    assert rem_group.json()["updated_count"] == 2


def test_batch_radarr_download(client: TestClient, monkeypatch: MonkeyPatch) -> None:
    _add_title(client, 931)
    _add_title(client, 932)

    # Unconfigured Radarr returns 400
    unconfigured = client.post("/api/v1/titles/batch/radarr", json={"tmdb_ids": [931]})
    assert unconfigured.status_code == 400

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        set_setting(session, radarr.URL_SETTING, "http://radarr.local")
        set_setting(session, radarr.API_KEY_SETTING, "test-key")
        set_setting(session, radarr.QUALITY_PROFILE_SETTING, "1")
        set_setting(session, radarr.ROOT_FOLDER_SETTING, "/movies")
        session.commit()

    queued: list[int] = []

    def fake_add_or_search(
        self: radarr.RadarrClient,
        *,
        tmdb_id: int,
        quality_profile_id: int,
        root_folder_path: str,
        minimum_availability: str = "released",
        search: bool = True,
        title: str | None = None,
        year: int | None = None,
    ) -> dict[str, object]:
        queued.append(tmdb_id)
        return {"id": tmdb_id, "tmdbId": tmdb_id}

    monkeypatch.setattr(radarr.RadarrClient, "add_or_search", fake_add_or_search)

    res = client.post("/api/v1/titles/batch/radarr", json={"tmdb_ids": [931, 932, 931]})
    assert res.status_code == 200, res.text
    assert res.json() == {"queued_count": 2, "failed_count": 0, "errors": []}
    assert queued == [931, 932]
