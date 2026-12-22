import gzip
import json
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_imports import KEY, MOVIES, PEOPLE

from iwanttowatch import imdb
from iwanttowatch.models import Availability, LibraryItem, Recommendation, Title, UserTitle


def test_person_details_affinity_and_filmography(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    # Set subscriptions to Netflix (8)
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        # Seed titles
        session.add_all(
            [
                Title(
                    tmdb_id=157336,
                    title="Interstellar",
                    original_title="Interstellar",
                    original_language="en",
                    year=2014,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                ),
                Title(
                    tmdb_id=27205,
                    title="Inception",
                    original_title="Inception",
                    original_language="en",
                    year=2010,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                ),
                Title(
                    tmdb_id=77,
                    title="Memento",
                    original_title="Memento",
                    original_language="en",
                    year=2000,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                ),
            ]
        )
        # Seed user ratings: Interstellar loved (9.5), Inception rated 8.0, Memento in Jellyfin library
        session.add(
            UserTitle(
                user_id=1,
                tmdb_id=157336,
                source="app",
                reaction="loved",
                rating=9.5,
                watched=True,
            )
        )
        session.add(
            UserTitle(
                user_id=1,
                tmdb_id=27205,
                source="imdb",
                rating=8.0,
                watched=True,
            )
        )
        session.add(
            LibraryItem(
                user_id=1,
                item_id="jellyfin-memento-item",
                tmdb_id=77,
                name="Memento",
                year=2000,
            )
        )
        # Seed streaming availability: Interstellar on Netflix (8) in IN
        session.add(
            Availability(
                tmdb_id=157336,
                region="IN",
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
        session.commit()

    res = client.get("/api/v1/people/525")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["id"] == 525
    assert body["name"] == "Christopher Nolan"
    assert body["is_favorite"] is False

    # Check affinity
    affinity = body["affinity"]
    assert affinity["rated_count"] == 2
    assert affinity["average_rating"] == 8.8  # (9.5 + 8.0) / 2 = 8.75 -> 8.8
    assert affinity["loved_count"] == 1
    assert affinity["liked_count"] == 1
    assert affinity["disliked_count"] == 0
    assert len(affinity["rated_films"]) == 2

    # Check filmography
    films = {f["tmdb_id"]: f for f in body["filmography"]}
    assert len(films) == 3
    # Interstellar
    assert films[157336]["user_rating"] == 9.5
    assert films[157336]["user_reaction"] == "loved"
    assert films[157336]["watched"] is True
    assert films[157336]["streaming_services"] == ["Netflix"]
    assert films[157336]["streaming_offers"] == [
        {
            "provider_id": 8,
            "name": "Netflix",
            "logo_path": "/netflix.jpg",
            "kind": "flatrate",
        }
    ]
    # Inception
    assert films[27205]["user_rating"] == 8.0
    assert films[27205]["user_reaction"] == "liked"
    assert films[27205]["watched"] is True
    # Memento
    assert films[77]["in_library"] is True
    assert films[77]["watched"] is False


def test_favorite_person_crud(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # Initial favorites list is empty
    assert client.get("/api/v1/people/favorites").json() == []

    # Add favorite
    put_res = client.put(
        "/api/v1/people/287/favorite",
        json={"name": "Brad Pitt", "role": "Acting", "profile_path": "/pitt.jpg"},
    )
    assert put_res.status_code == 200
    assert put_res.json() == {"ok": True, "is_favorite": True}

    # Verify favorites endpoint
    favs = client.get("/api/v1/people/favorites").json()
    assert len(favs) == 1
    assert favs[0]["person_id"] == 287
    assert favs[0]["name"] == "Brad Pitt"

    # Verify is_favorite flag in get_person
    person_res = client.get("/api/v1/people/287")
    assert person_res.status_code == 200, person_res.text
    person = person_res.json()
    assert person["is_favorite"] is True

    # Remove favorite
    del_res = client.delete("/api/v1/people/287/favorite")
    assert del_res.status_code == 200
    assert del_res.json() == {"ok": True, "is_favorite": False}
    assert client.get("/api/v1/people/favorites").json() == []


def test_person_not_found(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    res = client.get("/api/v1/people/999999")
    assert res.status_code == 404


def test_favorite_person_reasons_in_feed_scoring(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    # Favorite Christopher Nolan
    client.put(
        "/api/v1/people/525/favorite",
        json={"name": "Christopher Nolan", "role": "Directing"},
    )

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add_all(
            [
                Title(
                    tmdb_id=157336,
                    title="Interstellar",
                    original_title="Interstellar",
                    original_language="en",
                    year=2014,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                ),
                Title(
                    tmdb_id=27205,
                    title="Inception",
                    original_title="Inception",
                    original_language="en",
                    year=2010,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                ),
            ]
        )
        # Rate Interstellar
        session.add(
            UserTitle(
                user_id=1,
                tmdb_id=157336,
                source="app",
                rating=9.0,
                watched=True,
            )
        )
        session.commit()

    # Get title details for Inception (which is unwatched)
    res = client.get("/api/v1/titles/27205")
    assert res.status_code == 200, res.text
    detail = res.json()
    assert any("your favourite Christopher Nolan" in r for r in detail["reasons"])


def test_people_taste_overview(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    # Favorite Christopher Nolan
    client.put(
        "/api/v1/people/525/favorite",
        json={"name": "Christopher Nolan", "role": "Directing"},
    )

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add_all(
            [
                Title(
                    tmdb_id=157336,
                    title="Interstellar",
                    original_title="Interstellar",
                    original_language="en",
                    year=2014,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                    cast=[{"id": 10297, "name": "Matthew McConaughey"}],
                ),
                Title(
                    tmdb_id=27205,
                    title="Inception",
                    original_title="Inception",
                    original_language="en",
                    year=2010,
                    directors=[{"id": 525, "name": "Christopher Nolan"}],
                    cast=[{"id": 6193, "name": "Leonardo DiCaprio"}],
                ),
            ]
        )
        # Rate both films
        session.add(
            UserTitle(
                user_id=1,
                tmdb_id=157336,
                source="app",
                reaction="loved",
                rating=9.5,
                watched=True,
            )
        )
        session.add(
            UserTitle(
                user_id=1,
                tmdb_id=27205,
                source="app",
                reaction="liked",
                rating=8.5,
                watched=True,
            )
        )
        session.commit()

    res = client.get("/api/v1/people/taste")
    assert res.status_code == 200, res.text
    overview = res.json()
    assert len(overview["favorites"]) == 1
    assert overview["favorites"][0]["name"] == "Christopher Nolan"

    # Christopher Nolan directed 2 films (>= 2 threshold), so he appears in top_directors!
    assert len(overview["top_directors"]) == 1
    dir_info = overview["top_directors"][0]
    assert dir_info["id"] == 525
    assert dir_info["name"] == "Christopher Nolan"
    assert dir_info["rated_count"] == 2
    assert dir_info["average_rating"] == 9.0  # (9.5 + 8.5) / 2 = 9.0
    assert dir_info["loved_count"] == 1
    assert dir_info["liked_count"] == 1
    assert dir_info["is_favorite"] is True


def test_catalog_search_all_finds_actors_and_their_known_films(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # Search for an actor: "Brad Pitt"
    res = client.get("/api/v1/catalog/search-all", params={"query": "Brad Pitt"})
    assert res.status_code == 200, res.text
    data = res.json()
    assert len(data["people"]) == 1
    pitt = data["people"][0]
    assert pitt["id"] == 287
    assert pitt["name"] == "Brad Pitt"
    assert pitt["known_for_department"] == "Acting"
    # Films list includes his known film (Fight Club)
    movie_ids = [m["tmdb_id"] for m in data["movies"]]
    assert 550 in movie_ids
    fight_club = next(m for m in data["movies"] if m["tmdb_id"] == 550)
    assert fight_club["title"] == "Fight Club"

    # Search for a movie: "Drishyam"
    res_movie = client.get("/api/v1/catalog/search-all", params={"query": "Drishyam"})
    assert res_movie.status_code == 200
    data_movie = res_movie.json()
    assert len(data_movie["people"]) == 0
    assert {m["tmdb_id"] for m in data_movie["movies"]} == {301, 302}

    # Search for a director: "Nolan"
    res_nolan = client.get("/api/v1/catalog/search-all", params={"query": "Nolan"})
    assert res_nolan.status_code == 200
    data_nolan = res_nolan.json()
    assert len(data_nolan["people"]) == 1
    assert data_nolan["people"][0]["name"] == "Christopher Nolan"
    nolan_film_ids = [m["tmdb_id"] for m in data_nolan["movies"]]
    assert 157336 in nolan_film_ids  # Interstellar
    assert 27205 in nolan_film_ids  # Inception


def test_person_filmography_match_and_imdb_enrichment(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            Title(
                tmdb_id=157336,
                title="Interstellar",
                original_title="Interstellar",
                original_language="en",
                year=2014,
                imdb_rating=8.7,
                imdb_votes=2_100_000,
                directors=[{"id": 525, "name": "Christopher Nolan"}],
            )
        )
        session.flush()
        session.add(Recommendation(user_id=1, tmdb_id=157336, score=0.91, rank=1, reasons=[]))
        session.commit()

    res = client.get("/api/v1/people/525")
    assert res.status_code == 200, res.text
    filmography = res.json()["filmography"]
    interstellar = next(item for item in filmography if item["tmdb_id"] == 157336)
    assert interstellar["imdb_rating"] == 8.7
    assert interstellar["imdb_votes"] == 2_100_000
    assert interstellar["match"] == 91


def test_catalog_search_ai(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # Fails with 409 if no LLM is configured
    res_no_llm = client.post("/api/v1/catalog/search-ai", json={"query": "mystery thriller"})
    assert res_no_llm.status_code == 409

    # Empty query fails with 422
    assert client.post("/api/v1/catalog/search-ai", json={"query": "  "}).status_code == 422

    fake_llm = MagicMock()
    fake_llm.generate.return_value = json.dumps(
        {
            "movies": [
                {
                    "title": "Drishyam",
                    "year": 2013,
                    "why": "A father covers up an accidental crime to save his family.",
                }
            ],
            "people": [
                {
                    "name": "Christopher Nolan",
                    "why": "Director known for mind-bending narrative puzzles.",
                }
            ],
        }
    )

    monkeypatch.setattr(
        "iwanttowatch.api.library.provider_from_settings",
        lambda session, *args, **kwargs: fake_llm,
    )

    res = client.post("/api/v1/catalog/search-ai", json={"query": "intricate thriller"})
    assert res.status_code == 200, res.text
    data = res.json()

    assert len(data["movies"]) >= 1
    movie = next(m for m in data["movies"] if m["title"] == "Drishyam")
    assert movie["why"] == "A father covers up an accidental crime to save his family."

    assert len(data["people"]) == 1
    person = data["people"][0]
    assert person["name"] == "Christopher Nolan"
    assert person["why"] == "Director known for mind-bending narrative puzzles."


def test_person_filmography_popularity_prefers_voted_films_over_unreleased_buzz(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    monkeypatch.setitem(
        PEOPLE,
        901,
        {
            "id": 901,
            "name": "Test Director",
            "known_for_department": "Directing",
            "movie_credits": {
                "cast": [],
                "crew": [
                    {
                        "id": 9101,
                        "title": "Upcoming Hype",
                        "original_title": "Upcoming Hype",
                        "release_date": "2027-07-01",
                        "job": "Director",
                        "department": "Directing",
                        "vote_average": 0.0,
                        "vote_count": 0,
                        "popularity": 180.0,
                    },
                    {
                        "id": 9102,
                        "title": "Minor Indie",
                        "original_title": "Minor Indie",
                        "release_date": "2018-05-01",
                        "job": "Director",
                        "department": "Directing",
                        "vote_average": 6.4,
                        "vote_count": 40,
                        "popularity": 15.0,
                    },
                    {
                        "id": 9103,
                        "title": "Established Classic",
                        "original_title": "Established Classic",
                        "release_date": "2010-08-01",
                        "job": "Director",
                        "department": "Directing",
                        "vote_average": 8.2,
                        "vote_count": 25000,
                        "popularity": 45.0,
                    },
                ],
            },
        },
    )

    res = client.get("/api/v1/people/901")
    assert res.status_code == 200, res.text
    filmography = res.json()["filmography"]
    assert [f["tmdb_id"] for f in filmography] == [9103, 9102, 9101]
    assert filmography[0]["popularity_score"] > filmography[1]["popularity_score"]


def test_person_filmography_imdb_enrichment_lifts_regional_classics(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    # Turn IMDb ratings on and seed the local ratings dataset.
    imdb.ratings_file(tmp_path).write_bytes(
        gzip.compress(
            b"tconst\taverageRating\tnumVotes\ntt8413338\t8.6\t45000\ntt9990001\t6.0\t800\n"
        )
    )
    client.put("/api/v1/settings/imdb", json={"enabled": True})

    monkeypatch.setitem(
        MOVIES,
        9201,
        {
            "title": "Kumbalangi Nights",
            "original_title": "Kumbalangi Nights",
            "lang": "ml",
            "date": "2019-02-07",
            "imdb": "tt8413338",
        },
    )
    monkeypatch.setitem(
        MOVIES,
        9202,
        {
            "title": "Minor English Film",
            "original_title": "Minor English Film",
            "lang": "en",
            "date": "2022-03-10",
            "imdb": "tt9990001",
        },
    )
    monkeypatch.setitem(
        PEOPLE,
        902,
        {
            "id": 902,
            "name": "Regional Star",
            "known_for_department": "Acting",
            "movie_credits": {
                "cast": [
                    {
                        "id": 9201,
                        "title": "Kumbalangi Nights",
                        "original_title": "Kumbalangi Nights",
                        "release_date": "2019-02-07",
                        "character": "Shammi",
                        "vote_average": 8.0,
                        "vote_count": 60,
                        "popularity": 5.0,
                    },
                    {
                        "id": 9202,
                        "title": "Minor English Film",
                        "original_title": "Minor English Film",
                        "release_date": "2022-03-10",
                        "character": "Guest",
                        "vote_average": 6.0,
                        "vote_count": 250,
                        "popularity": 12.0,
                    },
                ],
                "crew": [],
            },
        },
    )

    res = client.get("/api/v1/people/902")
    assert res.status_code == 200, res.text
    filmography = res.json()["filmography"]
    # Regional classic gets enriched via external_ids + local IMDb dataset and leads!
    assert [f["tmdb_id"] for f in filmography] == [9201, 9202]
    assert filmography[0]["imdb_rating"] == 8.6
    assert filmography[0]["imdb_votes"] == 45000
    assert filmography[1]["imdb_rating"] == 6.0
    assert filmography[1]["imdb_votes"] == 800


def test_person_popular_matches_scores_uncached_and_reuses_cache(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    monkeypatch.setitem(
        MOVIES,
        9301,
        {
            "title": "Uncached Drama",
            "original_title": "Uncached Drama",
            "lang": "en",
            "date": "2018-04-12",
            "imdb": "tt9301001",
            "votes": 5000,
        },
    )
    monkeypatch.setitem(
        MOVIES,
        9302,
        {
            "title": "Watched Unrated",
            "original_title": "Watched Unrated",
            "lang": "en",
            "date": "2015-01-10",
            "imdb": "tt9302001",
            "votes": 4000,
        },
    )
    monkeypatch.setitem(
        PEOPLE,
        903,
        {
            "id": 903,
            "name": "Match Test Person",
            "known_for_department": "Acting",
            "movie_credits": {
                "cast": [
                    {
                        "id": 9301,
                        "title": "Uncached Drama",
                        "original_title": "Uncached Drama",
                        "release_date": "2018-04-12",
                        "character": "Lead",
                        "vote_average": 7.9,
                        "vote_count": 5000,
                        "popularity": 25.0,
                    },
                    {
                        "id": 9302,
                        "title": "Watched Unrated",
                        "original_title": "Watched Unrated",
                        "release_date": "2015-01-10",
                        "character": "Support",
                        "vote_average": 7.1,
                        "vote_count": 4000,
                        "popularity": 20.0,
                    },
                    {
                        "id": 9303,
                        "title": "Feed Film",
                        "original_title": "Feed Film",
                        "release_date": "2020-06-01",
                        "character": "Cameo",
                        "vote_average": 7.4,
                        "vote_count": 3000,
                        "popularity": 18.0,
                    },
                ],
                "crew": [],
            },
        },
    )

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add_all(
            [
                Title(
                    tmdb_id=9302,
                    title="Watched Unrated",
                    original_title="Watched Unrated",
                    original_language="en",
                    year=2015,
                ),
                Title(
                    tmdb_id=9303,
                    title="Feed Film",
                    original_title="Feed Film",
                    original_language="en",
                    year=2020,
                ),
                UserTitle(
                    user_id=1,
                    tmdb_id=9302,
                    source="app",
                    watched=True,
                ),
            ]
        )
        session.flush()
        session.add(Recommendation(user_id=1, tmdb_id=9303, score=0.84, rank=1, reasons=[]))
        session.commit()

    # Initial fetch only has the feed match, not the uncached film.
    initial = client.get("/api/v1/people/903")
    assert initial.status_code == 200, initial.text
    by_id = {f["tmdb_id"]: f for f in initial.json()["filmography"]}
    assert by_id[9301]["match"] is None
    assert by_id[9302]["match"] is None
    assert by_id[9303]["match"] == 84

    # Delayed popular-match endpoint scores unseen uncached titles and preserves feed/watched semantics.
    res = client.post("/api/v1/people/903/matches", json={"tmdb_ids": [9301, 9302, 9303]})
    assert res.status_code == 200, res.text
    scored = {m["tmdb_id"]: m for m in res.json()["matches"]}
    assert scored[9301]["match"] is not None
    assert 1 <= scored[9301]["match"] <= 99
    assert scored[9302]["match"] is None
    assert scored[9303]["match"] == 84

    # Subsequent person fetch picks up the in-memory cached score automatically.
    refetched = client.get("/api/v1/people/903")
    assert refetched.status_code == 200, refetched.text
    refetched_by_id = {f["tmdb_id"]: f for f in refetched.json()["filmography"]}
    assert refetched_by_id[9301]["match"] == scored[9301]["match"]


def test_person_filmography_preserves_multiple_roles_per_film(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    monkeypatch.setitem(
        PEOPLE,
        904,
        {
            "id": 904,
            "name": "Multi Role Filmmaker",
            "known_for_department": "Directing",
            "movie_credits": {
                "cast": [
                    {
                        "id": 9401,
                        "title": "Auteur Feature",
                        "original_title": "Auteur Feature",
                        "release_date": "2022-05-01",
                        "character": "Cameo",
                        "vote_average": 8.0,
                        "vote_count": 2000,
                        "popularity": 20.0,
                    },
                    {
                        "id": 9403,
                        "title": "Acting Only",
                        "original_title": "Acting Only",
                        "release_date": "2019-03-01",
                        "character": "",
                        "vote_average": 7.0,
                        "vote_count": 1000,
                        "popularity": 10.0,
                    },
                ],
                "crew": [
                    {
                        "id": 9401,
                        "title": "Auteur Feature",
                        "original_title": "Auteur Feature",
                        "release_date": "2022-05-01",
                        "job": "Screenplay",
                        "department": "Writing",
                        "vote_average": 8.0,
                        "vote_count": 2000,
                        "popularity": 20.0,
                    },
                    {
                        "id": 9401,
                        "title": "Auteur Feature",
                        "original_title": "Auteur Feature",
                        "release_date": "2022-05-01",
                        "job": "Director",
                        "department": "Directing",
                        "vote_average": 8.0,
                        "vote_count": 2000,
                        "popularity": 20.0,
                    },
                    {
                        "id": 9401,
                        "title": "Auteur Feature",
                        "original_title": "Auteur Feature",
                        "release_date": "2022-05-01",
                        "job": "Producer",
                        "department": "Production",
                        "vote_average": 8.0,
                        "vote_count": 2000,
                        "popularity": 20.0,
                    },
                    {
                        "id": 9402,
                        "title": "Script Only",
                        "original_title": "Script Only",
                        "release_date": "2020-07-01",
                        "job": "Screenplay",
                        "department": "Writing",
                        "vote_average": 7.5,
                        "vote_count": 1500,
                        "popularity": 15.0,
                    },
                ],
            },
        },
    )

    res = client.get("/api/v1/people/904")
    assert res.status_code == 200, res.text
    by_id = {f["tmdb_id"]: f for f in res.json()["filmography"]}

    assert by_id[9401]["job"] == "Director"
    assert by_id[9401]["character"] == "Cameo"
    assert by_id[9401]["roles"] == ["Director", "Screenplay", "Producer", "Actor"]

    assert by_id[9402]["job"] == "Screenplay"
    assert by_id[9402]["roles"] == ["Screenplay"]

    assert by_id[9403]["job"] is None
    assert by_id[9403]["roles"] == ["Actor"]
