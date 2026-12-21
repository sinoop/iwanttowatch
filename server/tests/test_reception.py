import json

import httpx
import pytest
import respx
import test_imports
from fastapi.testclient import TestClient
from test_imports import KEY
from test_persona import GEMINI, gemini_reply

from iwanttowatch.reception import normalize_audience_reception


def test_audience_reception_endpoint_reviews_and_caching(
    client: TestClient, mock: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    assert client.post("/api/v1/titles/201/reception").status_code == 409

    monkeypatch.setitem(
        test_imports.REVIEWS,
        201,
        [
            {
                "author": "Asha",
                "author_details": {"rating": 9.0},
                "content": "Warm ensemble performances and unforgettable music.",
            },
            {
                "author": "Dev",
                "author_details": {"rating": 7.0},
                "content": "Takes a little time to settle in, but deeply rewarding.",
            },
        ],
    )

    prompts: list[tuple[str, str, bool, list[dict[str, object]]]] = []
    payload = {
        "consensus": "acclaimed",
        "summary": (
            "Audiences praise its heartfelt performances, naturalistic writing, and rich "
            "atmosphere without relying on melodrama."
        ),
        "praised": [
            "Naturalistic, layered ensemble performances.",
            "Warm cinematography and memorable soundtrack.",
        ],
        "criticisms": [
            "Opening act can feel unhurried to viewers expecting a fast plot.",
        ],
        "best_for": "Viewers who enjoy character-driven family dramas with humor and heart.",
    }

    def gemini(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        system = body["systemInstruction"]["parts"][0]["text"]
        prompt = body["contents"][0]["parts"][0]["text"]
        if "what people say" not in system.lower():
            return gemini_reply("OK")
        json_mode = body.get("generationConfig", {}).get("responseMimeType") == "application/json"
        tools = body.get("tools") or []
        prompts.append((system, prompt, json_mode, tools))
        return gemini_reply(json.dumps(payload))

    mock.post(GEMINI).mock(side_effect=gemini)
    client.put("/api/v1/settings/llm", json={"provider": "gemini", "gemini_api_key": "k" * 30})

    initial = client.get("/api/v1/titles/201").json()
    assert initial["audience_reception"] is None

    analyzed = client.post("/api/v1/titles/201/reception").json()
    expected = {**payload, "review_count": 2, "web_grounded": False}
    assert analyzed["audience_reception"] == expected
    assert len(prompts) == 1
    assert prompts[0][2] is True
    assert prompts[0][3] == [{"google_search": {}}]
    assert "no spoilers" in prompts[0][0].lower()
    assert "Kumbalangi Nights" in prompts[0][1]
    assert "Warm ensemble performances" in prompts[0][1]
    assert "IMDb user reviews" in prompts[0][1]
    assert "riya" not in prompts[0][1].lower()

    # Cached on Title: subsequent GET or POST without force makes no extra LLM call.
    assert client.get("/api/v1/titles/201").json()["audience_reception"] == expected
    assert client.post("/api/v1/titles/201/reception").json()["audience_reception"] == expected
    assert len(prompts) == 1

    # Logged under purpose "reception".
    calls = client.get("/api/v1/settings/llm/calls").json()["calls"]
    assert calls[0]["purpose"] == "reception"

    # Forcing re-analysis triggers a fresh LLM call and updates stored values.
    updated_payload = {
        **payload,
        "consensus": "positive",
        "summary": "Updated spoiler-free consensus.",
    }
    mock.post(GEMINI).mock(return_value=gemini_reply(json.dumps(updated_payload)))
    forced = client.post("/api/v1/titles/201/reception?force=true").json()
    assert forced["audience_reception"]["consensus"] == "positive"
    assert forced["audience_reception"]["summary"] == "Updated spoiler-free consensus."

    # Malformed LLM reply fails cleanly with 502.
    mock.post(GEMINI).mock(return_value=gemini_reply("not json at all"))
    assert client.post("/api/v1/titles/201/reception?force=true").status_code == 502


def test_audience_reception_handles_missing_tmdb_reviews_gracefully(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    mock.post(GEMINI).mock(
        return_value=gemini_reply(
            json.dumps(
                {
                    "consensus": "insufficient",
                    "summary": "Too early for audience consensus.",
                    "praised": ["Should be cleared"],
                    "criticisms": ["Should also be cleared"],
                    "best_for": "Ignored when insufficient",
                }
            )
        )
    )
    client.put("/api/v1/settings/llm", json={"provider": "gemini", "gemini_api_key": "k" * 30})

    analyzed = client.post("/api/v1/titles/201/reception").json()
    assert analyzed["audience_reception"] == {
        "consensus": "insufficient",
        "summary": "Too early for audience consensus.",
        "praised": [],
        "criticisms": [],
        "best_for": "",
        "review_count": 0,
        "web_grounded": False,
    }


def test_audience_reception_normalization_variants() -> None:
    normalized = normalize_audience_reception(
        {
            "consensus": "Mostly Positive",
            "summary": "  Audiences loved the pacing and visuals.  ",
            "praised": [
                "- Crisp cinematography",
                "Crisp cinematography",
                "* Engaging lead performances",
                "Strong score",
                "Tight editing",
                "Fifth item trimmed",
            ],
            "criticisms": [
                "• Predictable third act",
                "Thin supporting characters",
                "Slightly long runtime",
                "Fourth criticism trimmed",
            ],
            "best_for": "Fans of slick thrillers.",
            "review_count": 4,
            "web_grounded": True,
        }
    )
    assert normalized == {
        "consensus": "positive",
        "summary": "Audiences loved the pacing and visuals.",
        "praised": [
            "Crisp cinematography",
            "Engaging lead performances",
            "Strong score",
            "Tight editing",
        ],
        "criticisms": [
            "Predictable third act",
            "Thin supporting characters",
            "Slightly long runtime",
        ],
        "best_for": "Fans of slick thrillers.",
        "review_count": 4,
        "web_grounded": True,
    }

    assert normalize_audience_reception({"consensus": "Polarizing", "summary": "Split views."}) == {
        "consensus": "divisive",
        "summary": "Split views.",
        "praised": [],
        "criticisms": [],
        "best_for": "",
        "review_count": 0,
        "web_grounded": False,
    }
    assert normalize_audience_reception({"consensus": "positive", "summary": ""}) is None
    assert normalize_audience_reception({"summary": "Missing consensus"}) is None


def test_audience_reception_web_grounding_with_gemini_and_searxng(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    payload = {
        "consensus": "positive",
        "summary": "IMDb and TMDb viewers praise the performances and visual craft.",
        "praised": ["Strong lead performances"],
        "criticisms": ["Measured first-act pacing"],
        "best_for": "Viewers who love character-driven cinema.",
    }

    # 1) Gemini returns groundingMetadata -> web_grounded is True.
    def gemini_grounded(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        system = body["systemInstruction"]["parts"][0]["text"]
        if "what people say" not in system.lower():
            return gemini_reply("OK")
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {"parts": [{"text": json.dumps(payload)}]},
                        "groundingMetadata": {
                            "webSearchQueries": ["Kumbalangi Nights IMDb user reviews"],
                        },
                    }
                ]
            },
        )

    mock.post(GEMINI).mock(side_effect=gemini_grounded)
    client.put("/api/v1/settings/llm", json={"provider": "gemini", "gemini_api_key": "k" * 30})
    grounded = client.post("/api/v1/titles/201/reception").json()
    assert grounded["audience_reception"]["web_grounded"] is True

    # 2) Configured SearXNG snippets are fetched and included in the prompt even when the LLM
    # itself does not return groundingMetadata.
    captured_prompts: list[str] = []

    def ollama_reply(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        user_msg = body["messages"][1]["content"]
        if "what people say" not in body["messages"][0]["content"].lower():
            return httpx.Response(200, json={"message": {"content": "OK"}})
        captured_prompts.append(user_msg)
        return httpx.Response(200, json={"message": {"content": json.dumps(payload)}})

    mock.post("http://ollama.local:11434/api/chat").mock(side_effect=ollama_reply)
    searxng_route = mock.get("http://searxng.local:8080/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Kumbalangi Nights (2019) - User reviews - IMDb",
                        "url": "https://www.imdb.com/title/tt8413338/reviews/",
                        "content": "Viewers praise Fahadh Faasil and the soulful music.",
                    }
                ]
            },
        )
    )
    client.delete("/api/v1/settings/llm/gemini")
    client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "ollama",
            "ollama_url": "http://ollama.local:11434",
            "model": "gemma4",
            "ollama_searxng_url": "http://searxng.local:8080",
        },
    )
    forced = client.post("/api/v1/titles/201/reception?force=true").json()
    assert searxng_route.called
    assert forced["audience_reception"]["web_grounded"] is True
    assert captured_prompts
    assert "[imdb.com]" in captured_prompts[0]
    assert "Viewers praise Fahadh Faasil" in captured_prompts[0]


def test_tmdb_reviews_fallback_endpoint(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /titles/{tmdb_id}/reviews returns TMDb audience reviews without any LLM."""
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    monkeypatch.setitem(
        test_imports.REVIEWS,
        201,
        [
            {
                "id": "rev-1",
                "author": "Asha",
                "author_details": {"name": "Asha M", "rating": 9.0},
                "content": "Warm ensemble performances and unforgettable music.",
                "created_at": "2024-01-15T10:00:00.000Z",
                "url": "https://www.themoviedb.org/review/rev-1",
            },
            {
                "id": "rev-2",
                "author": "Dev",
                "author_details": {"rating": None},
                "content": "Takes a little time to settle in, but deeply rewarding.",
            },
        ],
    )

    resp = client.get("/api/v1/titles/201/reviews")
    assert resp.status_code == 200
    reviews = resp.json()["reviews"]
    assert len(reviews) == 2
    assert reviews[0] == {
        "id": "rev-1",
        "author": "Asha M",
        "rating": 9.0,
        "content": "Warm ensemble performances and unforgettable music.",
        "created_at": "2024-01-15T10:00:00.000Z",
        "url": "https://www.themoviedb.org/review/rev-1",
    }
    assert reviews[1]["author"] == "Dev"
    assert reviews[1]["rating"] is None

    empty = client.get("/api/v1/titles/202/reviews")
    assert empty.status_code == 200
    assert empty.json() == {"reviews": []}
