"""Remakes of a film, in any language, from Wikidata.

TMDb doesn't link remakes to their originals, but Wikidata records that a film is
"based on" (P144) another, or that a film has a "derivative work" (P4969), and gives
each film's TMDb ID (P4947). Parodies, pornographic spoofs, and short films are left
out, so what remains is mostly remakes. No key is needed; answers are cached for 30
days, and a failed lookup just means no remakes are shown.
"""

import json
import logging
from datetime import timedelta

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

# Q24862 short film; Q185529 pornographic film; Q622548 parody film.
QUERY = """
SELECT DISTINCT ?tmdb WHERE {
  ?original wdt:P4947 "%d" .
  { ?film wdt:P144 ?original } UNION { ?original wdt:P4969 ?film }
  ?film wdt:P4947 ?tmdb .
  FILTER NOT EXISTS { ?film wdt:P31 wd:Q24862 }
  FILTER NOT EXISTS { ?film wdt:P136/wdt:P279* ?genre . VALUES ?genre { wd:Q185529 wd:Q622548 } }
}
"""


def remake_ids(session: Session, tmdb_id: int) -> list[int]:
    """TMDb IDs of films Wikidata says are based on this one."""
    key = f"wikidata:remakes:{tmdb_id}"
    cached = session.scalar(
        select(ApiCache.body).where(ApiCache.key == key, ApiCache.expires_at > utcnow())
    )
    if cached is not None:
        ids: list[int] = json.loads(cached)
        return ids
    try:
        response = httpx.get(
            SPARQL_URL,
            params={"query": QUERY % tmdb_id},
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
        return []
    ids = sorted({int(b["tmdb"]["value"]) for b in bindings if b["tmdb"]["value"].isdigit()})
    ids = [i for i in ids if i != tmdb_id]
    # Write only after the request, so it doesn't hold SQLite's write lock.
    values = {"body": json.dumps(ids), "expires_at": utcnow() + CACHE_FOR}
    session.execute(delete(ApiCache).where(ApiCache.expires_at <= utcnow()))
    session.execute(
        insert(ApiCache)
        .values(key=key, **values)
        .on_conflict_do_update(index_elements=[ApiCache.key], set_=values)
    )
    return ids
