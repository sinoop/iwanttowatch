"""Remakes of a film and the films it remakes, in any language, from Wikidata.

TMDb doesn't link remakes to their originals, but Wikidata records that a film is
"based on" (P144) another, or that a film has a "derivative work" (P4969), and gives
each film's TMDb ID (P4947). Parodies, pornographic spoofs, and short films are left
out, so what remains is mostly remakes. No key is needed; answers are cached for 30
days, and a failed lookup just means none are shown.
"""

import json
import logging
from datetime import timedelta
from typing import TypedDict

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session

from iwanttowatch import __version__
from iwanttowatch.db import utcnow
from iwanttowatch.models import ApiCache

log = logging.getLogger(__name__)

SPARQL_URL = "https://query.wikidata.org/sparql"
CACHE_FOR = timedelta(days=30)
TIMEOUT_SECONDS = 15

# ?derived is the remake in both branches. Q24862 short film; Q185529 pornographic
# film; Q622548 parody film.
QUERY = """
SELECT DISTINCT ?kind ?tmdb WHERE {
  {
    ?this wdt:P4947 "%(id)d" .
    ?derived (wdt:P144|^wdt:P4969) ?this .
    ?derived wdt:P4947 ?tmdb .
    BIND("remakes" AS ?kind)
  } UNION {
    ?derived wdt:P4947 "%(id)d" .
    ?derived (wdt:P144|^wdt:P4969) ?base .
    ?base wdt:P4947 ?tmdb .
    BIND("originals" AS ?kind)
  }
  FILTER NOT EXISTS { ?derived wdt:P31 wd:Q24862 }
  FILTER NOT EXISTS { ?derived wdt:P136/wdt:P279* ?genre . VALUES ?genre { wd:Q185529 wd:Q622548 } }
}
"""


class Related(TypedDict):
    originals: list[int]
    remakes: list[int]


def related_ids(session: Session, tmdb_id: int) -> Related:
    """TMDb IDs of the films this one is based on, and of films based on it."""
    key = f"wikidata:related:{tmdb_id}"
    cached = session.scalar(
        select(ApiCache.body).where(ApiCache.key == key, ApiCache.expires_at > utcnow())
    )
    if cached is not None:
        found: Related = json.loads(cached)
        return found
    try:
        response = httpx.get(
            SPARQL_URL,
            params={"query": QUERY % {"id": tmdb_id}},
            headers={
                "Accept": "application/sparql-results+json",
                # Wikidata asks clients to identify themselves.
                "User-Agent": f"iWantToWatch/{__version__} (self-hosted movie recommender)",
            },
            timeout=TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        bindings = response.json()["results"]["bindings"]
    except (httpx.HTTPError, ValueError, KeyError) as error:
        log.warning("Wikidata remakes lookup for %s failed: %s", tmdb_id, error)
        return {"originals": [], "remakes": []}

    def ids(kind: str) -> list[int]:
        return sorted(
            {
                int(b["tmdb"]["value"])
                for b in bindings
                if b["kind"]["value"] == kind and b["tmdb"]["value"].isdigit()
            }
            - {tmdb_id}
        )

    found = {"originals": ids("originals"), "remakes": ids("remakes")}
    # Write only after the request, so it doesn't hold SQLite's write lock.
    values = {"body": json.dumps(found), "expires_at": utcnow() + CACHE_FOR}
    session.execute(delete(ApiCache).where(ApiCache.expires_at <= utcnow()))
    session.execute(
        insert(ApiCache)
        .values(key=key, **values)
        .on_conflict_do_update(index_elements=[ApiCache.key], set_=values)
    )
    return found
