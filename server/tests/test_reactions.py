from datetime import date
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_imports import KEY

from iwanttowatch.feed import user_labels
from iwanttowatch.models import Title, UserTitle
from iwanttowatch.tags import TAGS
from iwanttowatch.taste import refresh_reaction_ratings, taste_summary


def add_title(
    client: TestClient, tmdb_id: int, genres: list[str], keywords: tuple[str, ...] = ()
) -> None:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            Title(tmdb_id=tmdb_id, title=f"Film {tmdb_id}", original_title=f"Film {tmdb_id}",
                  original_language="en", year=2020, genres=genres, keywords=list(keywords))
        )  # fmt: skip
        session.commit()


def react(client: TestClient, tmdb_id: int, reaction: str, tags: list[str]) -> Any:
    return client.put(
        f"/api/v1/titles/{tmdb_id}/reaction", json={"reaction": reaction, "tags": tags}
    )


def test_reaction_and_tags_feed_ratings_and_the_persona_summary(client: TestClient) -> None:
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200

    # Premam isn't in the catalogue yet, so rating it fetches it from TMDb.
    loved = react(client, 401, "loved", ["moved_me", "great_story"])
    assert loved.status_code == 200, loved.text
    assert loved.json()["reaction"] == "loved" and loved.json()["title"] == "Premam"
    [item] = client.get("/api/v1/ratings").json()["items"]
    assert (item["reaction"], item["tags"], item["rating"], item["source"]) == (
        "loved", ["moved_me", "great_story"], 9.5, "app"
    )  # fmt: skip

    # Mixed tags: caveat tag on a loved film, redeeming tag on a disliked film.
    mixed_loved = react(client, 401, "loved", ["moved_me", "too_slow"])
    assert mixed_loved.status_code == 200
    assert mixed_loved.json()["tags"] == ["moved_me", "too_slow"]

    assert react(client, 401, "loved", ["not_a_tag"]).status_code == 400
    six = ["moved_me", "great_story", "great_acting", "great_music", "too_slow", "weak_story"]
    assert react(client, 401, "loved", six).status_code == 422

    disliked = client.put(
        "/api/v1/titles/401/reaction",
        json={"reaction": "disliked", "tags": ["too_slow"], "note": "  Second half\n dragged "},
    )
    assert disliked.json()["note"] == "Second half\n dragged"
    assert client.get("/api/v1/titles/401/reaction").json()["note"] == "Second half\n dragged"
    [item] = client.get("/api/v1/ratings").json()["items"]
    assert (item["reaction"], item["rating"]) == ("disliked", 3.0)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        summary = taste_summary(session, 1)
    assert "What puts them off, in their own words: too slow (1 films)" in summary
    assert "Premam / പ്രേമം (2015, ml): didn't like (too slow)" in summary
    assert (
        'Their notes on recent films: Premam (2015, didn\'t like): "Second half dragged"' in summary
    )
    assert react(client, 401, "disliked", ["too_slow"]).json()["note"] is None  # blank clears it

    assert client.delete("/api/v1/titles/401/reaction").status_code == 204
    assert client.get("/api/v1/ratings").json()["total"] == 0


def test_watched_only_reaction(client: TestClient) -> None:
    add_title(client, 700, ["Drama"])
    # Mark as watched without a reaction or tags
    res = client.put("/api/v1/titles/700/reaction", json={"reaction": None, "watched": True})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["watched"] is True
    assert data["reaction"] is None
    assert data["tags"] == []
    assert data["note"] is None

    # Check GET returns watched status
    get_res = client.get("/api/v1/titles/700/reaction")
    assert get_res.status_code == 200
    assert get_res.json()["watched"] is True
    assert get_res.json()["reaction"] is None

    # Watched without rating should not appear in ratings feed list
    assert client.get("/api/v1/ratings").json()["total"] == 0

    # User can subsequently rate it
    rated = react(client, 700, "loved", ["moved_me"])
    assert rated.status_code == 200
    assert rated.json()["watched"] is True
    assert rated.json()["reaction"] == "loved"
    assert client.get("/api/v1/ratings").json()["total"] == 1


def test_reaction_scores_follow_the_users_own_rating_scale(client: TestClient) -> None:
    # Stable 3-point scores: in-app reactions keep distinct scores and never collide.
    scores = [4, 5, 6, 6, 7, 8, 8, 9, 9, 10]
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        for i, score in enumerate(scores):
            session.add(
                Title(
                    tmdb_id=100 + i, title=f"T{i}", original_title=f"T{i}", original_language="en"
                )
            )
            session.add(
                UserTitle(
                    user_id=1,
                    tmdb_id=100 + i,
                    source="imdb",
                    rating=score,
                    rated_at=date(2020, 1, 1),
                )
            )
        session.commit()
        # Backfill reaction for the imported ratings.
        assert refresh_reaction_ratings(session, 1) == 10
        session.commit()

    # Imported ratings map to 3-point reactions:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        ut = {e.tmdb_id: e.reaction for e in session.scalars(select(UserTitle)).all()}
    assert ut[109] == "loved"  # score 10
    assert ut[108] == "loved"  # score 9
    assert ut[105] == "liked"  # score 8
    assert ut[100] == "disliked"  # score 4

    add_title(client, 500, ["Drama"])
    expected = {"disliked": 3.0, "liked": 8.0, "loved": 9.5}
    for reaction, expected_score in expected.items():
        assert react(client, 500, reaction, []).status_code == 200
        rated = {i["tmdb_id"]: i for i in client.get("/api/v1/ratings").json()["items"]}
        assert rated[500]["rating"] == expected_score, reaction


def test_each_film_suggests_six_tags_that_fit_it_and_offers_the_rest_by_category(
    client: TestClient,
) -> None:
    add_title(client, 600, ["Thriller", "Crime"], ("twist ending",))
    add_title(client, 601, ["Comedy", "Romance"])

    def groups(film: dict[str, Any], side: str) -> dict[str, list[str]]:
        found: dict[str, list[str]] = {"suggested": [], "more": []}
        for tag in film[side]:
            found[tag["group"]].append(tag["id"])
        return found

    thriller_film = client.get("/api/v1/titles/600/reaction").json()
    thriller = groups(thriller_film, "liked_tags")
    # Only the suggestions picked for this film's genres and keywords are marked as fits.
    assert [t["id"] for t in thriller_film["liked_tags"] if t["fits"]] == [
        "clever_twist", "unexpected_suspense", "great_villain", "great_pacing",
    ]  # fmt: skip
    comedy_film = client.get("/api/v1/titles/601/reaction").json()
    comedy = groups(comedy_film, "liked_tags")
    # Story and acting fit any film; then the keyword match, then the two-genre fits,
    # the usual pick (suspense) before the others in list order.
    assert thriller["suggested"] == [
        "great_story", "great_acting", "clever_twist", "unexpected_suspense", "great_villain",
        "great_pacing",
    ]  # fmt: skip
    # Feel-good fits both genres; one-genre ties go to the usual picks.
    assert comedy["suggested"] == [
        "great_story", "great_acting", "feel_good", "great_music", "sharp_dialogue",
        "made_me_laugh",
    ]  # fmt: skip
    assert "lovely_romance" in comedy["more"] and "genuinely_scary" in comedy["more"]
    # Every positive tag is offered exactly once, so any of them can be picked.
    every = thriller["suggested"] + thriller["more"]
    assert sorted(every) == sorted(t.id for t in TAGS if t.positive)

    disliked = groups(comedy_film, "disliked_tags")
    assert disliked["suggested"] == [
        "weak_story", "predictable", "cliched", "cringe_dialogue", "unconvincing_acting",
        "not_funny",
    ]  # fmt: skip
    assert "not_scary" in disliked["more"]
    categories = {t["id"]: t["category"] for t in comedy_film["liked_tags"]}
    assert categories["great_acting"] == "performances" and categories["moved_me"] == "feel"
    assert {t["category"] for t in comedy_film["disliked_tags"]} == {
        "story", "performances", "craft", "feel",
    }  # fmt: skip


def add_imported(client: TestClient, scores: list[float], first_id: int = 100) -> None:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        for i, score in enumerate(scores):
            tmdb_id = first_id + i
            session.add(
                Title(
                    tmdb_id=tmdb_id, title=f"T{i}", original_title=f"T{i}", original_language="en"
                )
            )
            session.add(
                UserTitle(
                    user_id=1, tmdb_id=tmdb_id, source="imdb", rating=score,
                    rated_at=date(2020, 1, 1),
                )
            )  # fmt: skip
        session.commit()


def test_earlier_reactions_follow_ratings_imported_afterwards(client: TestClient) -> None:
    add_title(client, 500, ["Drama"])
    assert react(client, 500, "liked", []).status_code == 200
    assert client.get("/api/v1/ratings").json()["items"][0]["rating"] == 8.0  # the default

    # Imported ratings without reactions get backfilled by refresh_reaction_ratings:
    add_imported(client, [3, 4, 4, 5, 5, 6, 6, 7, 7, 8])
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert refresh_reaction_ratings(session, 1) == 10
        session.commit()
        assert refresh_reaction_ratings(session, 1) == 0  # nothing left to change
    rated = {i["tmdb_id"]: i for i in client.get("/api/v1/ratings").json()["items"]}
    assert rated[500]["rating"] == 8.0 and rated[500]["reaction"] == "liked"


def test_reactions_do_not_join_the_pool_they_are_scored_against(client: TestClient) -> None:
    add_imported(client, [4, 5, 6, 6, 7, 8, 8, 9, 9, 10])
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        before = {label.tmdb_id: label.value for label in user_labels(session, 1)}
    for tmdb_id in range(500, 520):
        add_title(client, tmdb_id, ["Drama"])
        assert react(client, tmdb_id, "liked", []).status_code == 200
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        after = {label.tmdb_id: label.value for label in user_labels(session, 1)}
    # Twenty "liked" films add no ties to the imported ratings' scale...
    assert all(after[i] == before[i] for i in before)
    # ...and each receives the discrete liked label weight (0.70).
    assert all(after[i] == 0.70 for i in range(500, 520))


def test_ratings_filtering_and_sorting(client: TestClient) -> None:
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            Title(
                tmdb_id=601,
                title="Inception",
                original_title="Inception",
                original_language="en",
                year=2010,
                genres=["Action", "Sci-Fi"],
                directors=[{"id": 1, "name": "Christopher Nolan"}],
                cast=[{"id": 2, "name": "Leonardo DiCaprio"}],
            )
        )
        session.add(
            Title(
                tmdb_id=602,
                title="Parasite",
                original_title="Gisaengchung",
                original_language="ko",
                year=2019,
                genres=["Thriller", "Drama"],
                directors=[{"id": 3, "name": "Bong Joon-ho"}],
                cast=[{"id": 4, "name": "Song Kang-ho"}],
            )
        )
        session.add(
            Title(
                tmdb_id=603,
                title="The Room",
                original_title="The Room",
                original_language="en",
                year=2003,
                genres=["Drama"],
                directors=[{"id": 5, "name": "Tommy Wiseau"}],
                cast=[{"id": 5, "name": "Tommy Wiseau"}],
            )
        )
        session.add(
            Title(
                tmdb_id=604,
                title="Spirited Away",
                original_title="Sen to Chihiro no Kamikakushi",
                original_language="ja",
                year=2001,
                genres=["Animation", "Fantasy"],
                directors=[{"id": 6, "name": "Hayao Miyazaki"}],
                cast=[],
            )
        )
        session.commit()

    # Rate them
    client.put(
        "/api/v1/titles/601/reaction",
        json={"reaction": "loved", "tags": ["mind_bending"], "note": "Masterpiece"},
    )
    client.put(
        "/api/v1/titles/602/reaction",
        json={"reaction": "loved", "tags": ["clever_twist"]},
    )
    client.put(
        "/api/v1/titles/603/reaction",
        json={"reaction": "disliked", "tags": ["unconvincing_acting"], "note": "Hilariously bad"},
    )
    client.put(
        "/api/v1/titles/604/reaction",
        json={"reaction": "liked", "tags": ["beautiful_visuals"]},
    )

    # 1. Unfiltered page & facets
    res = client.get("/api/v1/ratings").json()
    assert res["total"] == 4
    assert res["total_unfiltered"] == 4
    assert set(res["genres"]) >= {"Action", "Sci-Fi", "Thriller", "Drama", "Animation", "Fantasy"}
    assert set(res["decades"]) == {2010, 2000}
    assert res["reactions"] == {"loved": 2, "disliked": 1, "liked": 1}
    assert res["has_notes_count"] == 2
    assert set(res["tags"]) >= {
        "mind_bending",
        "clever_twist",
        "unconvincing_acting",
        "beautiful_visuals",
    }
    lang_map = {item["language"]: item["count"] for item in res["languages"]}
    assert lang_map["en"] == 2 and lang_map["ko"] == 1 and lang_map["ja"] == 1

    # 2. Text search (English title or original title)
    assert [
        i["tmdb_id"]
        for i in client.get("/api/v1/ratings", params={"query": "incept"}).json()["items"]
    ] == [601]
    assert [
        i["tmdb_id"]
        for i in client.get("/api/v1/ratings", params={"query": "kamikakushi"}).json()["items"]
    ] == [604]

    # 3. Filter by reaction
    loved = client.get("/api/v1/ratings", params={"reaction": "loved"}).json()
    assert loved["total"] == 2
    assert {i["tmdb_id"] for i in loved["items"]} == {601, 602}

    disliked = client.get("/api/v1/ratings", params={"reaction": "disliked"}).json()
    assert disliked["total"] == 1
    assert disliked["items"][0]["tmdb_id"] == 603

    # 4. Filter by language
    ko = client.get("/api/v1/ratings", params={"language": "ko"}).json()
    assert [i["tmdb_id"] for i in ko["items"]] == [602]

    # 5. Filter by genre
    scifi = client.get("/api/v1/ratings", params={"genre": "Sci-Fi"}).json()
    assert [i["tmdb_id"] for i in scifi["items"]] == [601]

    # 6. Filter by person (director or cast)
    nolan = client.get("/api/v1/ratings", params={"person": "nolan"}).json()
    assert [i["tmdb_id"] for i in nolan["items"]] == [601]

    song = client.get("/api/v1/ratings", params={"person": "song kang"}).json()
    assert [i["tmdb_id"] for i in song["items"]] == [602]

    # 7. Filter by tag
    twist = client.get("/api/v1/ratings", params={"tag": "clever_twist"}).json()
    assert [i["tmdb_id"] for i in twist["items"]] == [602]

    # 8. Filter by decade and year_min / year_max
    d2000s = client.get("/api/v1/ratings", params={"decade": 2000}).json()
    assert {i["tmdb_id"] for i in d2000s["items"]} == {603, 604}

    yr_range = client.get("/api/v1/ratings", params={"year_min": 2005, "year_max": 2019}).json()
    assert {i["tmdb_id"] for i in yr_range["items"]} == {601, 602}

    # 9. Filter by has_note
    notes = client.get("/api/v1/ratings", params={"has_note": True}).json()
    assert {i["tmdb_id"] for i in notes["items"]} == {601, 603}
    assert any(i["note"] == "Masterpiece" for i in notes["items"])

    # 10. Sorting
    by_react = client.get("/api/v1/ratings", params={"sort": "reaction"}).json()
    react_ids = [i["tmdb_id"] for i in by_react["items"]]
    assert react_ids[0] in {601, 602} and react_ids[1] in {601, 602}
    assert react_ids[2] == 604  # liked
    assert react_ids[3] == 603  # disliked

    by_year_desc = client.get("/api/v1/ratings", params={"sort": "year_desc"}).json()
    assert [i["tmdb_id"] for i in by_year_desc["items"]] == [602, 601, 603, 604]

    by_year_asc = client.get("/api/v1/ratings", params={"sort": "year_asc"}).json()
    assert [i["tmdb_id"] for i in by_year_asc["items"]] == [604, 603, 601, 602]

    by_title = client.get("/api/v1/ratings", params={"sort": "title_asc"}).json()
    assert [i["tmdb_id"] for i in by_title["items"]] == [601, 602, 604, 603]


def test_four_way_okay_reaction_and_sorting(client: TestClient) -> None:
    from iwanttowatch.taste import rating_to_reaction

    assert rating_to_reaction(9.0) == "loved"
    assert rating_to_reaction(7.5) == "liked"
    assert rating_to_reaction(6.0) == "okay"
    assert rating_to_reaction(5.5) == "okay"
    assert rating_to_reaction(5.0) == "disliked"

    for tmdb_id in (701, 702, 703, 704):
        add_title(client, tmdb_id, ["Drama"])
    assert react(client, 701, "loved", ["great_story"]).status_code == 200
    assert react(client, 702, "liked", ["great_acting"]).status_code == 200
    assert react(client, 703, "okay", ["great_story", "unconvincing_acting"]).status_code == 200
    assert react(client, 704, "disliked", ["weak_story"]).status_code == 200

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        labels = {label.tmdb_id: label.value for label in user_labels(session, 1)}
        assert labels[704] < labels[703] < labels[702] < labels[701]
        assert labels[703] == 0.45

    okay_only = client.get("/api/v1/ratings", params={"reaction": "okay"}).json()
    assert okay_only["total"] == 1
    assert okay_only["items"][0]["tmdb_id"] == 703
    assert set(okay_only["items"][0]["tags"]) == {"great_story", "unconvincing_acting"}

    by_react = client.get("/api/v1/ratings", params={"sort": "reaction"}).json()
    assert [i["tmdb_id"] for i in by_react["items"]] == [701, 702, 703, 704]


def test_unified_tag_aspects_are_two_sided_and_cover_all_tags(client: TestClient) -> None:
    from iwanttowatch.tags import ASPECTS, BY_ID, CATEGORY, SUGGESTED_ASPECTS_PER_FILM

    # Every tag in TAGS has a category, and every aspect pairs a positive + negative tag.
    assert set(BY_ID.keys()) == set(CATEGORY.keys())
    covered: set[str] = set()
    for aspect in ASPECTS:
        assert BY_ID[aspect.good_id].positive is True
        assert BY_ID[aspect.bad_id].positive is False
        covered.add(aspect.good_id)
        covered.add(aspect.bad_id)
        for legacy_bad in aspect.extra_bad_ids:
            assert BY_ID[legacy_bad].positive is False
            covered.add(legacy_bad)
    assert covered == set(BY_ID.keys())

    add_title(client, 801, ["Thriller", "Crime"], ("twist ending",))
    film = client.get("/api/v1/titles/801/reaction").json()
    aspects = film["tag_aspects"]
    assert len(aspects) == len(ASPECTS)
    suggested = [a for a in aspects if a["group"] == "suggested"]
    assert len(suggested) == SUGGESTED_ASPECTS_PER_FILM
    assert [a["id"] for a in suggested[:2]] == ["story", "acting"]
    assert any(a["fits"] and a["id"] == "twists" for a in suggested)
    assert {a["category"] for a in aspects} == {"story", "performances", "craft", "feel"}

    # Counterpart tags and legacy tags can both be saved on a reaction.
    resp = react(client, 801, "liked", ["satisfying_ending", "forgettable_music", "pacing_issues"])
    assert resp.status_code == 200
    assert set(resp.json()["tags"]) == {"satisfying_ending", "forgettable_music", "pacing_issues"}
