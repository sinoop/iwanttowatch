import httpx
import respx
from fastapi.testclient import TestClient
from test_imports import KEY


def test_remakes_and_originals_come_from_wikidata_and_are_cached(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    wikidata = mock.route(host="query.wikidata.org")
    wikidata.mock(return_value=httpx.Response(503))
    # A failed lookup shows nothing and is retried next time.
    assert client.get("/api/v1/titles/301/remakes").json() == {"originals": [], "remakes": []}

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
