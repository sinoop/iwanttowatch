import gzip
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx
import test_imports
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from test_imports import KEY
from test_persona import FILMS, GEMINI, add_ratings, gemini_reply

from iwanttowatch import feed as feed_module
from iwanttowatch import imdb
from iwanttowatch.feed import ASK_SYSTEM
from iwanttowatch.models import (
    AiPick,
    Availability,
    Feedback,
    FeedBuild,
    LibraryItem,
    Recommendation,
    Title,
    User,
    UserTitle,
)
from iwanttowatch.moods import MOODS_SYSTEM
from iwanttowatch.taste import REVIEW_SYSTEM, explain_match

base_details = test_imports._details


def feed(client: TestClient, **params: Any) -> dict[str, Any]:
    page: dict[str, Any] = client.get("/api/v1/feed", params=params).json()
    return page


def idle(client: TestClient) -> None:
    client.app.state.feed_worker.wait_until_idle()  # type: ignore[attr-defined]


def test_feed_suggests_unseen_films_the_user_can_play(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Malayalam Premam (401) streams free with ads on MX Player.
    monkeypatch.setitem(test_imports.WATCH, 401, {"IN": {"ads": [test_imports.MX]}})
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    # Drishyam (Hindi remake, 302) is on the user's Jellyfin server.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(LibraryItem(user_id=1, item_id="b" * 32, tmdb_id=302, name="D", year=2013))
        session.commit()
    # Picking services rebuilds the feed: Netflix, which has Kumbalangi Nights (201) in India.
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)

    page = feed(client)
    assert page["status"] == "ready" and page["error"] is None
    # Léon is rated, so it's left out. Drishyam (301) is only on services the user
    # doesn't have, or to rent; free services don't count unless picked (401), and the
    # Telugu Premam (402) streams nowhere.
    assert {i["tmdb_id"] for i in page["items"]} == {201, 302}
    by_id = {i["tmdb_id"]: i for i in page["items"]}
    assert [o["name"] for o in by_id[201]["availability"]["offers"]] == ["Netflix"]
    assert by_id[302]["availability"]["on_jellyfin"] is True
    assert all(1 <= i["match"] <= 99 for i in page["items"])
    assert {lang["language"] for lang in page["languages"]} == {"ml", "en"}
    assert page["decades"] == [2010]

    everything = feed(client, available_only=False)
    assert {i["tmdb_id"] for i in everything["items"]} == {201, 301, 302, 401, 402}
    unavailable = feed(client, unavailable_only=True)
    assert {i["tmdb_id"] for i in unavailable["items"]} == {301, 401, 402}
    assert [i["tmdb_id"] for i in feed(client, language="ml")["items"]] == [201]

    # Platform chips list where the feed's films can be played, Jellyfin first, counted
    # before filtering so the chips don't disappear once one is picked.
    assert [(p["key"], p["name"], p["count"]) for p in page["platforms"]] == [
        ("jellyfin", "Jellyfin", 1), ("8", "Netflix", 1), ("515", "MX Player", 1),
    ]  # fmt: skip
    assert [p["free"] for p in page["platforms"]] == [False, False, True]
    assert [i["tmdb_id"] for i in feed(client, platforms=["515"])["items"]] == [401]
    on_server = feed(client, platforms=["jellyfin"])
    assert [i["tmdb_id"] for i in on_server["items"]] == [302]
    assert on_server["platforms"] == page["platforms"]
    assert [i["tmdb_id"] for i in feed(client, platforms=["8"])["items"]] == [201]
    either = feed(client, platforms=["jellyfin", "8"], available_only=False)
    assert {i["tmdb_id"] for i in either["items"]} == {201, 302}

    # Rating a suggestion takes it out of the feed at once, without a rebuild.
    client.put("/api/v1/titles/201/reaction", json={"reaction": "liked"})
    assert [i["tmdb_id"] for i in feed(client)["items"]] == [302]

    detail = client.get("/api/v1/titles/302").json()
    assert detail["match"] == by_id[302]["match"]
    assert (
        detail["directors"] == [{"id": 9, "name": "A Director", "profile_path": None}]
        and detail["jellyfin_url"] is None
    )


def test_imdb_ratings_reach_the_feed_once_an_admin_turns_them_on(
    client: TestClient, mock: respx.MockRouter
) -> None:
    ratings = "tconst\taverageRating\tnumVotes\ntt8413338\t8.5\t22506\ntt0000001\t7.0\t10\n"
    download = mock.get(imdb.RATINGS_URL).respond(content=gzip.compress(ratings.encode()))
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)
    assert all(i["imdb"] is None for i in feed(client, available_only=False)["items"])
    assert not download.called

    on = client.put("/api/v1/settings/imdb", json={"enabled": True}).json()["imdb"]
    assert on["enabled"] is True
    idle(client)
    by_id = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    assert by_id[201]["imdb"] == {"id": "tt8413338", "rating": 8.5, "votes": 22506}
    assert client.get("/api/v1/titles/201").json()["imdb"]["rating"] == 8.5
    status = client.get("/api/v1/settings").json()["imdb"]
    assert status["rated_films"] == 1 and status["updated_at"] and status["error"] is None
    # The next build the same day reuses the downloaded file.
    client.post("/api/v1/feed/refresh")
    idle(client)
    assert download.call_count == 1

    client.put("/api/v1/settings/imdb", json={"enabled": False})
    idle(client)
    assert all(i["imdb"] is None for i in feed(client, available_only=False)["items"])
    assert client.get("/api/v1/settings").json()["imdb"]["rated_films"] == 0


def test_searched_title_populates_imdb_rating_on_demand_when_enabled(
    client: TestClient, mock: respx.MockRouter
) -> None:
    ratings = "tconst\taverageRating\tnumVotes\ntt0110413\t8.5\t1100000\n"
    download = mock.get(imdb.RATINGS_URL).respond(content=gzip.compress(ratings.encode()))
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/settings/imdb", json={"enabled": True})
    idle(client)

    # Film 101 (Léon) has never been loaded or added to the feed yet.
    detail = client.get("/api/v1/titles/101").json()
    assert detail["imdb"] == {"id": "tt0110413", "rating": 8.5, "votes": 1100000}

    # Requests only read what the feed build indexed: they never download the dataset,
    # which would hold the database's write lock for minutes.
    data_dir = client.app.state.data_dir  # type: ignore[attr-defined]
    imdb.ratings_file(data_dir).unlink(missing_ok=True)
    imdb.index_file(data_dir).unlink(missing_ok=True)
    assert client.get("/api/v1/titles/301").json()["imdb"] is None
    assert download.call_count == 1


def test_the_ai_reviews_the_feed_and_its_ratings_join_the_match(
    client: TestClient, mock: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The recommender doesn't find the Telugu Premam (402); only the AI can add it.
    found = feed_module.candidates
    monkeypatch.setattr(feed_module, "candidates", lambda *a: [i for i in found(*a) if i != 402])
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    add_ratings(client, FILMS)
    client.put("/api/v1/titles/201/reaction", json={"reaction": "loved", "tags": ["great_story"]})
    prompts: list[str] = []

    def gemini(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if "predict the rating" not in body["systemInstruction"]["parts"][0]["text"]:
            return gemini_reply("OK")
        prompt = body["contents"][0]["parts"][0]["text"]
        prompts.append(prompt)
        listed = re.findall(r"^(\d+)\. (.+?)(?: / .+?)? \(", prompt, re.MULTILINE)
        ratings = [
            {"n": int(n), "rating": 2 if title == "Premam" else 6, "why": f"About {title}."}
            for n, title in listed
        ]
        new = [
            {"title": "Premam", "year": 2016, "rating": 9.5, "why": "A gentle Telugu remake."},
            {"title": "Kumbalangi Nights", "year": 2019, "rating": 9, "why": "Already seen."},
            {"title": "No Such Film", "year": 1900, "rating": 9, "why": "Invented."},
        ]
        answer = {"ratings": ratings, "new": new}
        return gemini_reply("```json\n" + json.dumps(answer) + "\n```")

    mock.post(GEMINI).mock(side_effect=gemini)
    client.put("/api/v1/settings/llm", json={"provider": "gemini", "gemini_api_key": "k" * 30})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)

    # The AI sees the recommender's films, unseen ones only, without the recommender's
    # match, plus what the user said about films and nothing about who they are.
    assert len(prompts) == 1
    listed = re.findall(r"^\d+\. (.+?)(?: / .+?)? \((\d{4})", prompts[0], re.MULTILINE)
    assert sorted(listed) == [
        ("Drishyam", "2013"), ("Drishyam", "2013"), ("Léon: The Professional", "1994"),
        ("Premam", "2015"),
    ]  # fmt: skip
    assert "%" not in prompts[0].split("Films to rate:")[1].split("Already seen:")[0]
    assert "great story" in prompts[0] and "Kumbalangi Nights (2019)" in prompts[0]
    assert "riya" not in prompts[0].lower()

    by_id = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    # Its addition joins with its reason, a seen film doesn't, and an invented one can't.
    assert by_id[402]["reasons"][0] == "AI pick, expects 9.5/10: A gentle Telugu remake."
    assert 201 not in by_id
    # Its predictions count for a quarter of each match, so the Malayalam Premam it expects
    # the user to rate 2/10 falls below the Telugu one it expects 9.5 for.
    assert by_id[401]["reasons"][0] == "AI, expects 2/10: About Premam."
    assert by_id[402]["match"] > by_id[401]["match"]

    # Feedback rescores the feed without asking the AI again, keeping its view.
    client.put("/api/v1/titles/302/feedback", json={"kind": "up"})
    idle(client)
    assert len(prompts) == 1
    again = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    assert again[402]["reasons"][0] == by_id[402]["reasons"][0]
    assert again[401]["match"] < again[402]["match"]


def test_the_ais_predictions_share_the_scale_of_the_users_own_ratings(client: TestClient) -> None:
    # This user rates generously, so 8/10 is among their lowest ratings, yet their own 8
    # counts as "liked". An AI expecting 8/10 must count the same, not near the bottom.
    add_ratings(client, FILMS)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        joji = session.scalars(select(Title.tmdb_id).where(Title.title == "Joji")).one()
        own = {label.tmdb_id: label.value for label in feed_module.user_labels(session, 1)}
    predicted = feed_module.ai_labels(
        {i: AiPick(user_id=1, tmdb_id=i, rating=r, why="") for i, r in
         [(joji, 8.0), (1, 2.0), (2, 6.0), (3, 7.0), (4, 9.5)]}
    )  # fmt: skip
    assert predicted[joji] == own[joji]
    # Between reactions, a higher prediction still scores higher.
    assert predicted[1] < predicted[2] < predicted[3] < predicted[joji] < predicted[4]


# About 250 characters: two fit in what the app keeps of a "Why this?" answer, three don't.
LONG_SENTENCE = (
    "You rate gentle, character-driven Malayalam dramas very highly, and this one shares "
    "their warmth, small-town setting, and patient storytelling, though its long middle "
    "stretch and romantic focus may test you."
)


def test_the_ai_tags_moods_explains_and_answers_requests(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    add_ratings(client, FILMS)
    assert client.post("/api/v1/titles/301/why").status_code == 409
    assert client.post("/api/v1/feed/ask", json={"text": "Malayalam"}).status_code == 409
    prompts: dict[str, list[str]] = {"review": [], "moods": [], "why": [], "ask": []}
    json_mode: dict[str, bool] = {}

    def gemini(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        system = body["systemInstruction"]["parts"][0]["text"]
        prompt = body["contents"][0]["parts"][0]["text"]
        listed = re.findall(r"^(\d+)\. (.+?)(?: / .+?)? \(", prompt, re.MULTILINE)
        config = body.get("generationConfig", {})
        json_mode[system[:20]] = config.get("responseMimeType") == "application/json"
        if "predict the rating" in system:
            prompts["review"].append(system)
            # Only Léon gets moods here: one in another case, one not in the vocabulary.
            ratings = [
                {"n": int(n), "rating": 6, "why": "Fine."}
                | ({"moods": ["dark", "Gloomy"]} if title.startswith("Léon") else {})
                for n, title in listed
            ]
            return gemini_reply(json.dumps({"ratings": ratings, "new": []}))
        if "tag films with moods" in system:
            prompts["moods"].append(prompt)
            tags = [{"n": int(n), "moods": ["Heartfelt"]} for n, _ in listed]
            return gemini_reply(json.dumps({"moods": tags}))
        if "well a film fits their taste" in system:
            prompts["why"].append(prompt)
            if "Premam" in prompt:  # a rambling answer, longer than the app keeps
                return gemini_reply(" ".join([LONG_SENTENCE] * 3))
            return gemini_reply('"You love quiet family dramas, and this is one, if darker."')
        if "choose a film for a request" in system:
            prompts["ask"].append(prompt)
            # Picks the Malayalam films, plus a number not in the list and a repeat.
            lines = re.findall(r"^(\d+)\. .+ \(\d{4}; ml[;)]", prompt, re.MULTILINE)
            picks = [{"n": int(n), "why": f" Malayalam, number {n}. "} for n in lines]
            return gemini_reply(json.dumps({"picks": [{"n": 99, "why": "?"}, *picks, picks[0]]}))
        return gemini_reply("OK")

    mock.post(GEMINI).mock(side_effect=gemini)
    client.put("/api/v1/settings/llm", json={"provider": "gemini", "gemini_api_key": "k" * 30})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)

    assert "Mind-bending" in prompts["review"][0]
    # The review's moods replace the keyword ones; the films it left untagged go to one
    # mood call that describes films only.
    by_id = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    assert by_id[101]["moods"] == ["Dark"]
    assert len(prompts["moods"]) == 1
    tagged = re.findall(r"^\d+\. (.+?) \(", prompts["moods"][0], re.MULTILINE)
    assert "Léon: The Professional" not in tagged and "Drishyam" in tagged
    assert "Godfather" not in prompts["moods"][0] and "riya" not in prompts["moods"][0]
    assert all(by_id[i]["moods"] == ["Heartfelt"] for i in (301, 302, 401))

    # Moods are kept per film, so the next build doesn't ask again.
    client.post("/api/v1/feed/refresh")
    idle(client)
    assert len(prompts["review"]) == 2 and len(prompts["moods"]) == 1

    detail = client.post("/api/v1/titles/301/why").json()
    explanation = "You love quiet family dramas, and this is one, if darker."
    assert detail["explanation"] == explanation
    assert "Godfather" in prompts["why"][0] and "Drishyam" in prompts["why"][0]
    if detail["reasons"]:
        assert "Recommender match reasons:" in prompts["why"][0]
    assert "riya" not in prompts["why"][0].lower()
    # Asked once per user and film.
    assert client.get("/api/v1/titles/301").json()["explanation"] == explanation
    client.post("/api/v1/titles/301/why")
    assert len(prompts["why"]) == 1
    # Forcing a rerun asks the AI again.
    forced = client.post("/api/v1/titles/301/why?force=true").json()
    assert forced["explanation"] == explanation
    assert len(prompts["why"]) == 2
    # A long answer keeps its whole sentences, never a cut-off one.
    long = client.post("/api/v1/titles/401/why").json()["explanation"]
    assert long == f"{LONG_SENTENCE} {LONG_SENTENCE}"

    # A request picks from the filtered feed, sending film details but no taste data.
    everything = feed(client, available_only=False)["items"]
    answer = client.post(
        "/api/v1/feed/ask", params={"available_only": False}, json={"text": "Light Malayalam"}
    ).json()
    assert answer["considered"] == len(everything)
    malayalam = [i["tmdb_id"] for i in everything if i["original_language"] == "ml"]
    assert sorted(p["tmdb_id"] for p in answer["picks"]) == sorted(malayalam)
    assert all(re.fullmatch(r"Malayalam, number \d+\.", p["why"]) for p in answer["picks"])
    asked = prompts["ask"][0]
    assert asked.startswith("Request: Light Malayalam\n") and "Kumbalangi Nights" in asked
    assert "Godfather" not in asked and "riya" not in asked.lower()
    # The default filter leaves out films the user can't play, so the AI never sees them.
    playable = client.post("/api/v1/feed/ask", json={"text": "Malayalam"}).json()
    assert playable["considered"] == len(feed(client)["items"]) < len(everything)
    unavailable_ask = client.post(
        "/api/v1/feed/ask", params={"unavailable_only": True}, json={"text": "Malayalam"}
    ).json()
    assert unavailable_ask["considered"] == len(feed(client, unavailable_only=True)["items"])
    # The feed shows just the picks, in its own order.
    shown = feed(client, available_only=False, only=malayalam[::-1])["items"]
    assert [i["tmdb_id"] for i in shown] == malayalam
    assert client.post("/api/v1/feed/ask", json={"text": "  "}).status_code == 422

    # Gemini is held to well-formed JSON where the app parses the reply, and only there.
    on = {key for key, on in json_mode.items() if on}
    assert on == {REVIEW_SYSTEM[:20], MOODS_SYSTEM[:20], ASK_SYSTEM[:20]}
    assert len(json_mode) == 5  # with the Settings test and "Why this?"


def test_discover_reads_on_past_films_the_user_has_seen(client: TestClient) -> None:
    # TMDb lists 25 pages of Malayalam films, best first; the user has seen the top 50.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        for i in range(1, 51):
            session.add(
                Title(tmdb_id=i, title=f"F{i}", original_title=f"F{i}", original_language="ml")
            )
            session.add(UserTitle(user_id=1, tmdb_id=i, source="imdb", watched=True))
        user = session.get(User, 1)
        assert user is not None
        user.languages, user.subscriptions = ["ml"], []
        session.commit()
        pages: list[int] = []

        class Tmdb:
            def get(self, path: str, params: dict[str, Any], cache: timedelta) -> dict[str, Any]:
                assert path == "/discover/movie" and params["with_original_language"] == "ml"
                pages.append(page := params["page"])
                return {"results": [{"id": i} for i in range(20 * page - 19, 20 * page + 1)],
                        "total_pages": 25}  # fmt: skip

        found = feed_module.candidates(session, Tmdb(), user, [])  # type: ignore[arg-type]
    # It reads on until it has 40 unseen films, rather than stopping at seen ones.
    assert pages == [1, 2, 3, 4, 5]
    assert found == list(range(51, 101))


def test_feed_waits_for_a_tmdb_key(client: TestClient) -> None:
    # The first visit starts a build.
    assert feed(client)["status"] in {"queued", "building", "failed"}
    idle(client)
    page = feed(client)
    assert page["status"] == "failed" and page["error"] == "Add a TMDb API key in Settings first"


def test_feedback_hides_films_and_reorders_the_feed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Both Drishyams (301, 302) share a director nobody else in the catalogue has.
    def details(tmdb_id: int) -> dict[str, Any]:
        d = base_details(tmdb_id)
        if tmdb_id in (301, 302):
            d["credits"]["crew"] = [{"id": 7, "name": "Jeethu Joseph", "job": "Director"}]
        return d

    monkeypatch.setattr(test_imports, "_details", details)
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)
    before = {i["tmdb_id"]: i["match"] for i in feed(client, available_only=False)["items"]}
    assert set(before) == {201, 301, 302, 401, 402}

    # Less like this: Drishyam leaves the feed, and once the feed is rescored the
    # other film by its director falls below everything else.
    assert client.put("/api/v1/titles/301/feedback", json={"kind": "down"}).status_code == 200
    page = feed(client, available_only=False)
    assert 301 not in {i["tmdb_id"] for i in page["items"]} and page["rescoring"] is True
    idle(client)
    page = feed(client, available_only=False)
    after = {i["tmdb_id"]: i["match"] for i in page["items"]}
    assert page["rescoring"] is False
    assert after[302] < before[302]
    assert after[302] < min(after[i] for i in (201, 401, 402))

    # More like this keeps the film and shows the thumb.
    client.put("/api/v1/titles/201/feedback", json={"kind": "up"})
    assert {i["tmdb_id"]: i["thumbs_up"] for i in feed(client, available_only=False)["items"]}[201]

    # Not interested, not now, and seen it all hide the film.
    client.put("/api/v1/titles/401/feedback", json={"kind": "dismissed"})
    snooze = client.put("/api/v1/titles/402/feedback", json={"kind": "snoozed"}).json()
    assert snooze["until"] is not None
    client.put("/api/v1/titles/302/feedback", json={"kind": "seen"})
    assert [i["tmdb_id"] for i in feed(client, available_only=False)["items"]] == [201]
    # Seen it counts as watched, so it shows on the rating dialog's film as unrated.
    assert client.get("/api/v1/titles/302/reaction").json()["reaction"] is None

    # A snooze ends on its own; undo brings back the rest.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        entry = session.get(Feedback, (1, 402))
        assert entry is not None
        entry.until = datetime.now(UTC) - timedelta(minutes=1)
        session.commit()
    for tmdb_id in (401, 302, 301):
        assert client.delete(f"/api/v1/titles/{tmdb_id}/feedback").status_code == 204
    idle(client)
    shown = {i["tmdb_id"] for i in feed(client, available_only=False)["items"]}
    assert shown == {201, 301, 302, 401, 402}


def test_the_shortlist_keeps_films_with_their_match_until_they_are_watched(
    client: TestClient,
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)
    assert feed(client)["shortlist_count"] == 0

    assert client.put("/api/v1/titles/401/shortlist").status_code == 204
    assert client.put("/api/v1/titles/401/shortlist").status_code == 204  # idempotent
    everything = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    assert everything[401]["shortlisted"] and not everything[201]["shortlisted"]
    without_saved = feed(client, hide_shortlisted=True, available_only=False)
    assert 401 not in {i["tmdb_id"] for i in without_saved["items"]}
    assert without_saved["shortlist_count"] == 1
    saved = feed(client, shortlist=True, available_only=False)
    assert [i["tmdb_id"] for i in saved["items"]] == [401] and saved["shortlist_count"] == 1
    assert saved["items"][0]["match"] == everything[401]["match"]
    # Platform chips count the shortlist only.
    assert sum(p["count"] for p in saved["platforms"]) <= 1
    # Saving a film overrides having turned it down.
    client.put("/api/v1/titles/401/feedback", json={"kind": "dismissed"})
    assert [i["tmdb_id"] for i in feed(client, shortlist=True, available_only=False)["items"]] == [
        401
    ]

    # A film that has left the feed (or isn't cached yet) joins the shortlist immediately
    # without waiting for a background rescore.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.execute(delete(Recommendation).where(Recommendation.tmdb_id == 402))
        session.commit()
    assert client.get("/api/v1/titles/402").json()["shortlisted"] is False
    client.put("/api/v1/titles/402/shortlist")
    assert client.get("/api/v1/titles/402").json()["shortlisted"] is True
    saved = feed(client, shortlist=True, available_only=False)
    assert {i["tmdb_id"] for i in saved["items"]} == {401, 402}
    idle(client)
    saved = feed(client, shortlist=True, available_only=False)
    assert {i["tmdb_id"] for i in saved["items"]} == {401, 402}

    # Watching a film takes it off; so does removing it.
    client.put("/api/v1/titles/401/reaction", json={"reaction": "liked"})
    assert client.delete("/api/v1/titles/402/shortlist").status_code == 204
    saved = feed(client, shortlist=True, available_only=False)
    assert saved["items"] == [] and saved["shortlist_count"] == 0


def test_any_film_gets_a_match_like_the_feeds_and_seen_films_show_the_rating(
    client: TestClient,
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    add_ratings(client, FILMS)
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)
    engine = client.app.state.engine  # type: ignore[attr-defined]
    feed_module.rescore_feed(engine, 1)
    before = {i["tmdb_id"]: i for i in feed(client, available_only=False)["items"]}
    assert {201, 301, 302, 401} <= set(before)

    # A film outside the feed, such as one found by searching, is scored with the
    # feed's films, so it gets the match and reasons it would have there.
    with Session(engine) as session:
        session.execute(delete(Recommendation).where(Recommendation.tmdb_id == 302))
        session.commit()
    detail = client.get("/api/v1/titles/302").json()
    assert detail["match"] == before[302]["match"]
    assert detail["reasons"] == before[302]["reasons"]
    assert detail["seen"] is None
    # Looking at it doesn't add it to the feed.
    assert 302 not in {i["tmdb_id"] for i in feed(client, available_only=False)["items"]}

    # Seen films show the user's rating instead of a match.
    loved = client.get("/api/v1/titles/101").json()
    assert loved["match"] is None and loved["seen"]["reaction"] == "loved"
    imported = client.get("/api/v1/titles/9000").json()  # Kumbalangi Nights, rated 10
    assert imported["match"] is None
    assert imported["seen"] == {"rating": 10.0, "reaction": "loved"}
    client.put("/api/v1/titles/401/feedback", json={"kind": "seen"})
    assert client.get("/api/v1/titles/401").json()["seen"] == {"rating": None, "reaction": None}


def test_feed_can_be_ordered_by_rating_year_or_runtime(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtimes = {201: 135, 301: 160, 302: 110, 401: 156}
    ratings = {201: 8.6, 301: 8.3, 302: 6.5, 401: 8.1, 402: 6.2}

    def details(tmdb_id: int) -> dict[str, Any]:
        d = base_details(tmdb_id)
        if tmdb_id in runtimes:
            d["runtime"] = runtimes[tmdb_id]
        if tmdb_id in ratings:
            d["vote_average"] = ratings[tmdb_id]
        return d

    monkeypatch.setattr(test_imports, "_details", details)
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)

    def order(sort: str) -> list[int]:
        return [i["tmdb_id"] for i in feed(client, available_only=False, sort=sort)["items"]]

    default_order = order("recommended")
    assert default_order == [i["tmdb_id"] for i in feed(client, available_only=False)["items"]]
    assert order("rating") == [201, 301, 401, 302, 402]
    assert order("newest") == [201, 402, 401, 301, 302]
    assert order("oldest") == [302, 301, 401, 402, 201]
    # 402 has no runtime, so it goes last when sorting shortest first.
    assert order("shortest") == [302, 201, 401, 301, 402]

    # Highest match sorts by score descending, breaking ties by rank, unlike
    # recommended which follows feed diversity rank.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        rec_last = session.get(Recommendation, (1, default_order[-1]))
        assert rec_last is not None
        rec_last.score = 0.99
        session.commit()

    assert order("recommended") == default_order
    assert order("match")[0] == default_order[-1]


def test_adult_feed_can_be_filtered_by_certificate_limit(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)

    page = feed(client, available_only=False)
    assert page["certificates"] == ["U", "U/A 7+", "U/A 13+", "U/A 16+", "A"]
    assert {i["tmdb_id"] for i in page["items"]} == {201, 301, 302, 401, 402}
    assert {
        i["tmdb_id"] for i in feed(client, available_only=False, max_certificate="U")["items"]
    } == {
        301,
        401,
    }
    assert {
        i["tmdb_id"] for i in feed(client, available_only=False, max_certificate="U/A 7+")["items"]
    } == {201, 301, 401}

    client.put("/api/v1/me/streaming", json={"region": "US", "subscriptions": []})
    idle(client)
    us_page = feed(client, available_only=False)
    assert us_page["certificates"] == ["G", "PG", "PG-13", "R", "NC-17"]
    assert {
        i["tmdb_id"] for i in feed(client, available_only=False, max_certificate="PG")["items"]
    } == {
        201,
        301,
        401,
    }
    assert {
        i["tmdb_id"] for i in feed(client, available_only=False, max_certificate="PG-13")["items"]
    } == {201, 301, 302, 401}


def test_refresh_with_targeted_language_and_genre_finds_more_movies(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    movie_501 = {
        "title": "Aavesham",
        "original_title": "ആവേശം",
        "lang": "ml",
        "date": "2024-04-11",
        "imdb": "tt27074078",
        "certs": {"IN": "U/A 13+"},
        "votes": 50,
        "genres": [{"id": 35, "name": "Comedy"}, {"id": 28, "name": "Action"}],
    }
    monkeypatch.setitem(test_imports.MOVIES, 501, movie_501)
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    idle(client)

    initial = feed(client, available_only=False, language="ml", genre="Comedy")
    assert 501 not in {i["tmdb_id"] for i in initial["items"]}
    assert initial["total"] == 0

    resp = client.post("/api/v1/feed/refresh", params={"language": "ml", "genre": "Comedy"})
    assert resp.status_code == 202
    idle(client)

    updated = feed(client, available_only=False, language="ml", genre="Comedy")
    assert 501 in {i["tmdb_id"] for i in updated["items"]}
    assert updated["total"] >= 1

    all_films = feed(client, available_only=False)
    assert 501 in {i["tmdb_id"] for i in all_films["items"]}
    assert 201 in {i["tmdb_id"] for i in all_films["items"]}


def test_explain_match_includes_reasons_and_metadata(client: TestClient) -> None:
    add_ratings(client, FILMS)
    captured: list[tuple[str, str]] = []

    class DummyLlm:
        def generate(
            self,
            system: str,
            prompt: str,
            *,
            json_reply: bool = False,
            web_search: bool = False,
        ) -> str:
            captured.append((system, prompt))
            return (
                "+ Fast-paced story that matches what you loved about Maanaadu.\n"
                "- Pacing slows down in the middle section.\n\n"
                "- Values: Ambition, Sacrifice\n"
                "- Real story: No\n"
                "- Remake: Original film.\n"
                "- Other famous films: Manam, 13B"
            )

    title = Title(
        tmdb_id=9999,
        title="24",
        original_title="24",
        original_language="ta",
        year=2016,
        runtime=164,
        genres=["Action", "Science Fiction", "Thriller"],
        ai_moods=["Mind-bending", "Thrilling"],
    )
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(title)
        session.commit()
        res = explain_match(
            session,
            user_id=1,
            title=title,
            llm=DummyLlm(),
            reasons=["Like Maanaadu, which you rated highly", "AI: pick reason"],
        )
        assert res == (
            "+ Fast-paced story that matches what you loved about Maanaadu.\n"
            "- Pacing slows down in the middle section."
        )
        assert title.themes_note == (
            "- Values: Ambition, Sacrifice\n"
            "- Real story: No\n"
            "- Remake: Original film.\n"
            "- Other famous films: Manam, 13B"
        )
        assert len(captured) == 1
        system, prompt = captured[0]
        assert "well a film fits their taste" in system
        assert "hours and minutes" in system
        assert "Real story:" in system
        assert "2h 44m" in prompt
        assert "Mood / Feel: Mind-bending, Thrilling" in prompt
        assert "Recommender match reasons: Like Maanaadu, which you rated highly" in prompt
        assert "Films I watched already:" in prompt
        assert "AI: pick reason" not in prompt


def test_explain_match_also_populates_family_watchability_without_leaking_sections(
    client: TestClient,
) -> None:
    class DummyLlm:
        def generate(
            self,
            system: str,
            prompt: str,
            *,
            json_reply: bool = False,
            web_search: bool = False,
        ) -> str:
            return (
                "+ Gripping thriller pacing that matches your top picks.\n"
                "- Dark family tension may feel heavy.\n\n"
                "- Values: Family loyalty, cleverness\n"
                "- Real story: No\n"
                "- Remake: Original film.\n"
                "- Other famous films: Memories\n\n"
                "- Family score: 7\n"
                "- Recommended age: 13+\n"
                "- Sex & nudity: None — No sex scenes or nudity.\n"
                "- Violence & gore: Mild — Tense confrontation with minimal blood.\n"
                "- Profanity: Mild — Rare mild language.\n"
                "- Substances: None — No alcohol or drug use.\n"
                "- Frightening & intense: Moderate — Sustained suspense and peril.\n"
                "- Family summary: Fine for families with teenagers; no sexual content or gore."
            )

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    title = Title(
        tmdb_id=9998,
        title="Drishyam",
        original_title="Drishyam",
        original_language="ml",
        year=2013,
        runtime=160,
        genres=["Crime", "Drama", "Thriller"],
        certifications={"IN": "U/A 13+"},
    )
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(title)
        session.add(Availability(tmdb_id=9998, region="IN", offers=[]))
        session.commit()
        fit = explain_match(session, user_id=1, title=title, llm=DummyLlm())
        assert fit == (
            "+ Gripping thriller pacing that matches your top picks.\n"
            "- Dark family tension may feel heavy."
        )
        assert title.themes_note == (
            "- Values: Family loyalty, cleverness\n"
            "- Real story: No\n"
            "- Remake: Original film.\n"
            "- Other famous films: Memories"
        )
        assert title.family_watchability == {
            "score": 7,
            "recommended_age": "13+",
            "summary": "Fine for families with teenagers; no sexual content or gore.",
            "sex_nudity": {"level": "none", "note": "No sex scenes or nudity."},
            "violence_gore": {
                "level": "mild",
                "note": "Tense confrontation with minimal blood.",
            },
            "profanity": {"level": "mild", "note": "Rare mild language."},
            "substances": {"level": "none", "note": "No alcohol or drug use."},
            "frightening": {"level": "moderate", "note": "Sustained suspense and peril."},
        }

    res = client.get("/api/v1/titles/9998")
    assert res.status_code == 200, res.text
    detail = res.json()
    assert detail["explanation"] == fit
    assert detail["family_watchability"]["score"] == 7
    assert detail["family_watchability"]["sex_nudity"]["level"] == "none"


def test_person_images_and_backfill_on_title_detail(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def details_with_photos(tmdb_id: int) -> dict[str, Any]:
        d = base_details(tmdb_id)
        d["credits"] = {
            "cast": [
                {"id": 101, "name": "Fahadh Faasil", "profile_path": "/fahadh.jpg"},
                {"id": 102, "name": "Shane Nigam", "profile_path": None},
            ],
            "crew": [
                {
                    "id": 201,
                    "name": "Madhu C. Narayanan",
                    "job": "Director",
                    "profile_path": "/madhu.jpg",
                }
            ],
        }
        return d

    monkeypatch.setattr(test_imports, "_details", details_with_photos)
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    # Newly fetched film includes profile_path on directors and cast.
    fresh = client.get("/api/v1/titles/201")
    assert fresh.status_code == 200, fresh.text
    body = fresh.json()
    assert body["directors"] == [
        {"id": 201, "name": "Madhu C. Narayanan", "profile_path": "/madhu.jpg"}
    ]
    assert body["cast"] == [
        {"id": 101, "name": "Fahadh Faasil", "profile_path": "/fahadh.jpg"},
        {"id": 102, "name": "Shane Nigam", "profile_path": None},
    ]

    # Legacy cached film lacking profile_path keys is backfilled once from TMDb.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        title = session.get(Title, 201)
        assert title is not None
        title.directors = [{"id": 201, "name": "Madhu C. Narayanan"}]
        title.cast = [{"id": 101, "name": "Fahadh Faasil"}]
        session.commit()

    backfilled = client.get("/api/v1/titles/201").json()
    assert backfilled["directors"] == [
        {"id": 201, "name": "Madhu C. Narayanan", "profile_path": "/madhu.jpg"}
    ]
    assert backfilled["cast"] == [
        {"id": 101, "name": "Fahadh Faasil", "profile_path": "/fahadh.jpg"}
    ]

    # Subsequent read uses the backfilled DB keys without requiring TMDb again.
    monkeypatch.setattr(
        test_imports,
        "_details",
        lambda _: (_ for _ in ()).throw(AssertionError("unexpected fetch")),
    )
    cached = client.get("/api/v1/titles/201").json()
    assert cached["directors"] == backfilled["directors"]
    assert cached["cast"] == backfilled["cast"]


def test_feed_excludes_documentaries(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    doc_movie = {
        "title": "David Attenborough: A Life on Our Planet",
        "original_title": "David Attenborough: A Life on Our Planet",
        "lang": "en",
        "date": "2020-09-28",
        "imdb": "tt11989890",
        "certs": {"IN": "U", "US": "PG"},
        "votes": 500,
        "genres": [{"id": 99, "name": "Documentary"}],
    }
    monkeypatch.setitem(test_imports.MOVIES, 601, doc_movie)
    monkeypatch.setitem(test_imports.WATCH, 601, {"IN": {"flatrate": [test_imports.NETFLIX]}})
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)

    # 1. Discover query excluded the documentary, so it isn't in the feed
    page = feed(client, available_only=False)
    assert page["status"] == "ready"
    assert 601 not in {i["tmdb_id"] for i in page["items"]}
    assert "Documentary" not in page["genres"]

    # 2. Targeted refresh for Documentary returns no candidates
    resp = client.post("/api/v1/feed/refresh", params={"genre": "Documentary"})
    assert resp.status_code == 202
    idle(client)
    page_doc = feed(client, available_only=False, genre="Documentary")
    assert 601 not in {i["tmdb_id"] for i in page_doc["items"]}
    assert page_doc["total"] == 0

    # 3. Even if a documentary was already stored in Recommendation (e.g. from an earlier build)
    # or present on the user's Jellyfin server, the feed endpoint and rescore hide it
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            LibraryItem(
                user_id=1,
                item_id="d" * 32,
                tmdb_id=601,
                name="David Attenborough",
                year=2020,
            )
        )
        session.add(
            Recommendation(
                user_id=1,
                tmdb_id=601,
                score=0.95,
                rank=0,
                reasons=["Great match"],
            )
        )
        session.commit()

    page = feed(client, available_only=False)
    assert 601 not in {i["tmdb_id"] for i in page["items"]}
    assert "Documentary" not in page["genres"]

    # 4. Rescoring drops the documentary from recommendations
    client.put("/api/v1/titles/201/reaction", json={"reaction": "liked"})
    idle(client)
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        from sqlalchemy import select

        recs = session.scalars(
            select(Recommendation.tmdb_id).where(Recommendation.user_id == 1)
        ).all()
        assert 601 not in recs


def test_feed_content_type_filtering(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # 701: Stand-up comedy special (e.g. Zakir Khan: Haq Se Single)
    standup_special = {
        "title": "Zakir Khan: Haq Se Single",
        "original_title": "Zakir Khan: Haq Se Single",
        "lang": "hi",
        "date": "2017-07-08",
        "imdb": "tt7123456",
        "certs": {"IN": "U/A 16+"},
        "votes": 500,
        "genres": [{"id": 35, "name": "Comedy"}],
        "keywords": [{"id": 9716, "name": "stand-up comedy"}],
        "runtime": 92,
    }
    # 702: Concert film
    concert_film = {
        "title": "Taylor Swift: The Eras Tour",
        "original_title": "Taylor Swift: The Eras Tour",
        "lang": "en",
        "date": "2023-10-13",
        "imdb": "tt28814949",
        "certs": {"IN": "U"},
        "votes": 400,
        "genres": [{"id": 10402, "name": "Music"}],
        "keywords": [{"id": 6029, "name": "concert film"}],
        "runtime": 169,
    }
    # 703: Short film (< 40 min)
    short_film = {
        "title": "Piper",
        "original_title": "Piper",
        "lang": "en",
        "date": "2016-06-16",
        "imdb": "tt5613056",
        "certs": {"IN": "U"},
        "votes": 300,
        "genres": [{"id": 16, "name": "Animation"}],
        "keywords": [{"id": 1595, "name": "short film"}],
        "runtime": 6,
    }
    monkeypatch.setitem(test_imports.MOVIES, 701, standup_special)
    monkeypatch.setitem(test_imports.MOVIES, 702, concert_film)
    monkeypatch.setitem(test_imports.MOVIES, 703, short_film)
    monkeypatch.setitem(test_imports.WATCH, 701, {"IN": {"flatrate": [test_imports.PRIME]}})
    monkeypatch.setitem(test_imports.WATCH, 702, {"IN": {"flatrate": [test_imports.HOTSTAR]}})
    monkeypatch.setitem(test_imports.WATCH, 703, {"IN": {"flatrate": [test_imports.HOTSTAR]}})

    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8, 119, 2336]})
    idle(client)

    # 1. By default ("movies" / Movies only), non-movies (stand-up, concert, short) are excluded
    page_default = feed(client, available_only=False)
    assert page_default["status"] == "ready"
    assert 701 not in {i["tmdb_id"] for i in page_default["items"]}
    assert 702 not in {i["tmdb_id"] for i in page_default["items"]}
    assert 703 not in {i["tmdb_id"] for i in page_default["items"]}

    # 2. Even if present in Recommendations, default feed hides them
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(
            Recommendation(user_id=1, tmdb_id=701, score=0.92, rank=0, reasons=["Great match"])
        )
        session.add(
            Recommendation(user_id=1, tmdb_id=702, score=0.91, rank=1, reasons=["Great match"])
        )
        session.add(
            Recommendation(user_id=1, tmdb_id=703, score=0.90, rank=2, reasons=["Great match"])
        )
        session.commit()

    page_movies = feed(client, available_only=False, content_type="movies")
    assert 701 not in {i["tmdb_id"] for i in page_movies["items"]}
    assert 702 not in {i["tmdb_id"] for i in page_movies["items"]}
    assert 703 not in {i["tmdb_id"] for i in page_movies["items"]}

    # 3. Requesting content_type="standup" shows the standup special
    page_standup = feed(client, available_only=False, content_type="standup")
    assert 701 in {i["tmdb_id"] for i in page_standup["items"]}
    assert 702 not in {i["tmdb_id"] for i in page_standup["items"]}

    # 4. Requesting content_type="concerts" shows the concert film
    page_concerts = feed(client, available_only=False, content_type="concerts")
    assert 702 in {i["tmdb_id"] for i in page_concerts["items"]}
    assert 701 not in {i["tmdb_id"] for i in page_concerts["items"]}

    # 5. Requesting content_type="all" shows all of them
    page_all = feed(client, available_only=False, content_type="all")
    assert {701, 702, 703}.issubset({i["tmdb_id"] for i in page_all["items"]})

    # 6. Profile preference: updating default_content_type updates user's default feed
    resp = client.put("/api/v1/me/profile", json={"default_content_type": "standup"})
    assert resp.status_code == 200
    assert resp.json()["default_content_type"] == "standup"

    # Default feed call without content_type param now uses user's default_content_type ("standup")
    page_pref = feed(client, available_only=False)
    assert 701 in {i["tmdb_id"] for i in page_pref["items"]}
    assert 702 not in {i["tmdb_id"] for i in page_pref["items"]}


def test_feed_filters_by_decade(client: TestClient) -> None:
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        session.add(FeedBuild(user_id=1, status="ready", built_at=datetime.now(UTC)))
        session.add_all(
            [
                Title(
                    tmdb_id=801,
                    title="80s Film",
                    original_title="80s Film",
                    original_language="en",
                    year=1985,
                    genres=["Adventure"],
                ),
                Title(
                    tmdb_id=802,
                    title="90s Film",
                    original_title="90s Film",
                    original_language="en",
                    year=1994,
                    genres=["Crime"],
                ),
                Title(
                    tmdb_id=803,
                    title="00s Film",
                    original_title="00s Film",
                    original_language="en",
                    year=2008,
                    genres=["Action"],
                ),
                Title(
                    tmdb_id=804,
                    title="20s Film",
                    original_title="20s Film",
                    original_language="en",
                    year=2023,
                    genres=["Drama"],
                ),
            ]
        )
        session.flush()
        session.add_all(
            [
                Recommendation(user_id=1, tmdb_id=801, score=0.90, rank=0, reasons=["Classic"]),
                Recommendation(user_id=1, tmdb_id=802, score=0.85, rank=1, reasons=["Classic"]),
                Recommendation(user_id=1, tmdb_id=803, score=0.80, rank=2, reasons=["Hit"]),
                Recommendation(user_id=1, tmdb_id=804, score=0.75, rank=3, reasons=["Recent"]),
            ]
        )
        session.commit()

    # 1. Unfiltered feed includes all decades in descending order
    page = feed(client, available_only=False)
    assert page["decades"] == [2020, 2000, 1990, 1980]
    assert {i["tmdb_id"] for i in page["items"]} >= {801, 802, 803, 804}

    # 2. Filter by decade=1980 returns only the 80s film
    page_80s = feed(client, available_only=False, decade=1980)
    assert {i["tmdb_id"] for i in page_80s["items"]} == {801}

    # 3. Filter by decade=1990 returns only the 90s film
    page_90s = feed(client, available_only=False, decade=1990)
    assert {i["tmdb_id"] for i in page_90s["items"]} == {802}

    # 4. Filter by decade=2000 returns only the 00s film
    page_00s = feed(client, available_only=False, decade=2000)
    assert {i["tmdb_id"] for i in page_00s["items"]} == {803}

    # 5. Filter by decade=2020 returns only the 20s film
    page_20s = feed(client, available_only=False, decade=2020)
    assert {i["tmdb_id"] for i in page_20s["items"]} == {804}

    # 6. Combining decade with genre
    page_80s_adventure = feed(client, available_only=False, decade=1980, genre="Adventure")
    assert {i["tmdb_id"] for i in page_80s_adventure["items"]} == {801}

    page_80s_crime = feed(client, available_only=False, decade=1980, genre="Crime")
    assert len(page_80s_crime["items"]) == 0

    # 7. Filter by year_min / year_max range
    page_range = feed(client, available_only=False, year_min=1990, year_max=2009)
    assert {i["tmdb_id"] for i in page_range["items"]} == {802, 803}

    page_min_only = feed(client, available_only=False, year_min=2000)
    assert {i["tmdb_id"] for i in page_min_only["items"]} == {803, 804}


def test_title_release_date_and_status(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        test_imports,
        "_details",
        lambda tmdb_id: {
            **base_details(tmdb_id),
            **({"release_date": "2019-02-07", "status": "Released"} if tmdb_id == 201 else {}),
        },
    )
    assert client.put("/api/v1/settings/tmdb", json={"api_key": KEY}).status_code == 200
    client.put("/api/v1/titles/101/reaction", json={"reaction": "loved"})
    feed(client)
    idle(client)

    detail = client.get("/api/v1/titles/201").json()
    assert detail["release_date"] == "2019-02-07"
    assert detail["status"] == "Released"

    page = feed(client, available_only=False)
    by_id = {i["tmdb_id"]: i for i in page["items"]}
    assert by_id[201]["release_date"] == "2019-02-07"
    assert by_id[201]["status"] == "Released"


def test_feed_theatrical_filter(client: TestClient) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    res = client.get("/api/v1/feed?theatrical=true")
    assert res.status_code == 200
    idle(client)
    res = client.get("/api/v1/feed?theatrical=true")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ready"
    assert data["total"] > 0
    item = data["items"][0]
    assert item["is_theatrical"] is True
    assert item["availability"]["in_theaters"] is True
    assert "match" in item

    # Refreshing theatrical feed keeps status ready and works with filters
    refresh_res = client.post("/api/v1/feed/refresh?theatrical=true")
    assert refresh_res.status_code == 202
    idle(client)
    res_after = client.get("/api/v1/feed?theatrical=true")
    assert res_after.json()["status"] == "ready"
    assert res_after.json()["total"] > 0

    # Filter theatrical items by genre
    res_drama = client.get("/api/v1/feed?theatrical=true&genre=Drama")
    assert res_drama.status_code == 200
    drama_data = res_drama.json()
    assert drama_data["total"] > 0
    for it in drama_data["items"]:
        assert "Drama" in it["genres"]


def test_feed_recently_added_filter_and_profile_days(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(test_imports.WATCH, 201, {"IN": {"flatrate": [test_imports.NETFLIX]}})
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    client.put("/api/v1/me/streaming", json={"region": "IN", "subscriptions": [8]})
    idle(client)

    # Profile setting for recently_added_days
    prof = client.put("/api/v1/me/profile", json={"recently_added_days": 14})
    assert prof.status_code == 200
    assert prof.json()["recently_added_days"] == 14
    assert client.put("/api/v1/me/profile", json={"recently_added_days": 0}).status_code == 422

    # First request queues scoped build for recently_added
    res = client.get("/api/v1/feed?recently_added=true")
    assert res.status_code == 200
    idle(client)

    res = client.get("/api/v1/feed?recently_added=true")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ready"
    assert data["total"] > 0
    assert "match" in data["items"][0]

    # Refreshing recently_added does not wipe out the main feed
    refresh_res = client.post("/api/v1/feed/refresh?recently_added=true")
    assert refresh_res.status_code == 202
    idle(client)
    main_page = feed(client)
    assert main_page["status"] == "ready"


def test_profile_languages_update_and_order(client: TestClient) -> None:
    res = client.put("/api/v1/me/profile", json={"languages": ["ml", "en", "ml", "ta"]})
    assert res.status_code == 200
    assert res.json()["languages"] == ["ml", "en", "ta"]

    reordered = client.put("/api/v1/me/profile", json={"languages": ["ta", "ml"]})
    assert reordered.status_code == 200
    assert reordered.json()["languages"] == ["ta", "ml"]

    invalid = client.put("/api/v1/me/profile", json={"languages": ["english"]})
    assert invalid.status_code == 422


def test_feed_theatrical_includes_user_and_rated_languages(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    ml_movie: dict[str, object] = {
        "title": "Aattam",
        "original_title": "ആട്ടം",
        "lang": "ml",
        "date": "2024-01-05",
        "imdb": None,
        "certs": {},
    }
    ta_movie: dict[str, object] = {
        "title": "Meiyazhagan",
        "original_title": "மெய்யழகன்",
        "lang": "ta",
        "date": "2024-09-27",
        "imdb": None,
        "certs": {},
    }
    ta_seed: dict[str, object] = {
        "title": "Kadaisi Vivasayi",
        "original_title": "கடைசி விவசாயி",
        "lang": "ta",
        "date": "2022-02-11",
        "imdb": None,
        "certs": {},
    }
    monkeypatch.setitem(test_imports.MOVIES, 991, ml_movie)
    monkeypatch.setitem(test_imports.MOVIES, 992, ta_movie)
    monkeypatch.setitem(test_imports.MOVIES, 993, ta_seed)

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    # User explicitly prefers Malayalam first, English second, and rated a Tamil film.
    client.put("/api/v1/me/profile", json={"languages": ["ml", "en"]})
    client.put("/api/v1/titles/993/reaction", json={"reaction": "loved"})
    idle(client)

    res = client.get("/api/v1/feed?theatrical=true")
    assert res.status_code == 200
    idle(client)

    page = client.get("/api/v1/feed?theatrical=true").json()
    assert page["status"] == "ready"
    ids = {item["tmdb_id"] for item in page["items"]}
    assert {991, 992} <= ids
    lang_codes = [entry["language"] for entry in page["languages"]]
    assert "ml" in lang_codes
    assert lang_codes.index("ml") < lang_codes.index("en")

    ml_only = client.get("/api/v1/feed?theatrical=true&language=ml").json()
    assert 991 in {item["tmdb_id"] for item in ml_only["items"]}


def test_title_detail_trailer_url_selection_and_backfill(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    movie_with_videos: dict[str, object] = {
        "title": "Trailer Film",
        "original_title": "Trailer Film",
        "lang": "ta",
        "date": "2026-12-11",
        "imdb": None,
        "certs": {},
        "videos": [
            {
                "site": "Vimeo",
                "key": "vimeo123",
                "type": "Trailer",
                "official": True,
                "published_at": "2026-11-01T00:00:00.000Z",
            },
            {
                "site": "YouTube",
                "key": "teaserKey1",
                "type": "Teaser",
                "official": True,
                "published_at": "2026-11-02T00:00:00.000Z",
            },
            {
                "site": "YouTube",
                "key": "unofficialKey",
                "type": "Trailer",
                "official": False,
                "published_at": "2026-11-05T00:00:00.000Z",
            },
            {
                "site": "YouTube",
                "key": "officialTrailer",
                "type": "Trailer",
                "official": True,
                "published_at": "2026-11-03T00:00:00.000Z",
            },
        ],
    }
    movie_without_videos: dict[str, object] = {
        "title": "No Trailer Film",
        "original_title": "No Trailer Film",
        "lang": "ta",
        "date": "2026-12-11",
        "imdb": None,
        "certs": {},
        "videos": [],
    }
    monkeypatch.setitem(test_imports.MOVIES, 994, movie_with_videos)
    monkeypatch.setitem(test_imports.MOVIES, 995, movie_without_videos)

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    detail = client.get("/api/v1/titles/994").json()
    assert detail["trailer_url"] == "https://www.youtube.com/watch?v=officialTrailer"

    no_trailer = client.get("/api/v1/titles/995").json()
    assert no_trailer["trailer_url"] is None

    # Simulate a legacy cached Title with trailer_key=None and verify backfill populates it.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        stored = session.get(Title, 994)
        assert stored is not None
        stored.trailer_key = None
        session.commit()

    refreshed = client.get("/api/v1/titles/994").json()
    assert refreshed["trailer_url"] == "https://www.youtube.com/watch?v=officialTrailer"
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        stored_995 = session.get(Title, 995)
        assert stored_995 is not None
        assert stored_995.trailer_key == ""


def test_title_detail_backdrop_path_and_backfill(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    movie_with_backdrop: dict[str, object] = {
        "title": "Backdrop Film",
        "original_title": "Backdrop Film",
        "lang": "en",
        "date": "2026-12-11",
        "imdb": None,
        "certs": {},
        "backdrop_path": "/backdrop-996.jpg",
    }
    movie_without_backdrop: dict[str, object] = {
        "title": "No Backdrop Film",
        "original_title": "No Backdrop Film",
        "lang": "en",
        "date": "2026-12-11",
        "imdb": None,
        "certs": {},
        "backdrop_path": None,
    }
    monkeypatch.setitem(test_imports.MOVIES, 996, movie_with_backdrop)
    monkeypatch.setitem(test_imports.MOVIES, 997, movie_without_backdrop)

    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})

    detail = client.get("/api/v1/titles/996").json()
    assert detail["backdrop_path"] == "/backdrop-996.jpg"

    no_backdrop = client.get("/api/v1/titles/997").json()
    assert no_backdrop["backdrop_path"] is None

    # Simulate a legacy cached Title with backdrop_path=None and verify backfill populates it.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        stored = session.get(Title, 996)
        assert stored is not None
        stored.backdrop_path = None
        session.commit()

    refreshed = client.get("/api/v1/titles/996").json()
    assert refreshed["backdrop_path"] == "/backdrop-996.jpg"
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        stored_997 = session.get(Title, 997)
        assert stored_997 is not None
        assert stored_997.backdrop_path == ""
