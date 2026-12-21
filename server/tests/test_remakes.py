import json

import httpx
import respx
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_clash import GEMINI, gemini_reply
from test_imports import KEY

from iwanttowatch.models import AppSetting, Title


def test_remakes_and_originals_come_from_wikidata_and_are_cached(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    wikidata = mock.route(host="query.wikidata.org")
    wikidata.mock(return_value=httpx.Response(503))
    # A failed lookup shows nothing and is retried next time.
    assert client.get("/api/v1/titles/301/remakes").json()["remakes"] == []

    # 999 isn't on TMDb any more; Wikidata can list the film itself.
    rows = [("remakes", "402"), ("remakes", "101"), ("remakes", "999"),
            ("remakes", "301"), ("originals", "201")]  # fmt: skip
    body = {"results": {"bindings": [{"kind": {"value": k}, "tmdb": {"value": i}}
                                     for k, i in rows]}}  # fmt: skip
    wikidata.mock(return_value=httpx.Response(200, json=body))
    found = client.get("/api/v1/titles/301/remakes").json()
    assert [(r["tmdb_id"], r["year"], r["original_language"]) for r in found["remakes"]] == [
        (101, 1994, "fr"),
        (402, 2016, "te"),
    ]
    assert [r["tmdb_id"] for r in found["originals"]] == [201]
    assert '"301"' in wikidata.calls.last.request.url.params["query"]

    client.get("/api/v1/titles/301/remakes")
    assert wikidata.call_count == 2


def test_ai_names_remakes_when_wikidata_has_none_and_tmdb_backs_them_up(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with Session(engine) as session:
        session.merge(AppSetting(key="gemini_api_key", value="test-key"))
        session.merge(AppSetting(key="llm_order", value="gemini"))
        # The Telugu Premam credits the Malayalam one's writer; Kumbalangi Nights and
        # Léon have nothing in common with it.
        films = [(401, "Premam", 2015, [50]), (402, "Premam", 2016, [50, 51]),
                 (201, "Kumbalangi Nights", 2019, [52]), (101, "Léon", 1994, [53])]  # fmt: skip
        for tmdb_id, name, year, writers in films:
            people = [{"id": i, "name": f"Writer {i}"} for i in writers]
            session.add(Title(tmdb_id=tmdb_id, title=name, original_title=name,
                              original_language="ml", year=year, writers=people))  # fmt: skip
        session.commit()
    mock.route(host="query.wikidata.org").mock(
        return_value=httpx.Response(200, json={"results": {"bindings": []}})
    )
    # Léon was released before; Kumbalangi Nights after, but it isn't a remake.
    answer = {"original": {"title": "Premam", "year": 2015},
              "remakes": [{"title": "Léon", "year": 1994},
                          {"title": "Kumbalangi Nights", "year": 2019},
                          {"title": "No Such Film"}]}  # fmt: skip
    gemini = mock.post(GEMINI).mock(return_value=gemini_reply(json.dumps(answer)))

    found = client.get("/api/v1/titles/402/remakes").json()
    assert [r["tmdb_id"] for r in found["originals"]] == [401]
    assert found["remakes"] == []
    assert found["suggested_by_ai"] is True
    assert "Premam" in gemini.calls.last.request.content.decode()

    client.get("/api/v1/titles/402/remakes")
    assert gemini.call_count == 1
