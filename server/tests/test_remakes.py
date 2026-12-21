import httpx
import respx
from fastapi.testclient import TestClient
from test_imports import KEY


def test_remakes_come_from_wikidata_and_are_cached(
    client: TestClient, mock: respx.MockRouter
) -> None:
    client.put("/api/v1/settings/tmdb", json={"api_key": KEY})
    wikidata = mock.route(host="query.wikidata.org")
    wikidata.mock(return_value=httpx.Response(503))
    # A failed lookup shows no remakes and is retried next time.
    assert client.get("/api/v1/titles/301/remakes").json() == []

    # 999 isn't on TMDb any more; Wikidata can list the film itself.
    ids = ["402", "101", "999", "301"]
    body = {"results": {"bindings": [{"tmdb": {"value": i}} for i in ids]}}
    wikidata.mock(return_value=httpx.Response(200, json=body))
    remakes = client.get("/api/v1/titles/301/remakes").json()
    assert [(r["tmdb_id"], r["year"], r["original_language"]) for r in remakes] == [
        (101, 1994, "fr"),
        (402, 2016, "te"),
    ]
    assert '"301"' in wikidata.calls.last.request.url.params["query"]

    client.get("/api/v1/titles/301/remakes")
    assert wikidata.call_count == 2
