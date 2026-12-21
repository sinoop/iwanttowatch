"""Remakes of a film and the films it remakes, in any language.

TMDb doesn't link remakes to their originals, but Wikidata records that a film is
"based on" (P144) another, or that a film has a "derivative work" (P4969), and gives
each film's TMDb ID (P4947). Parodies, pornographic spoofs, and short films are left
out, so what remains is mostly remakes. No key is needed; answers are cached for 30
days, and a failed lookup just means none are shown. When Wikidata has nothing and an
LLM is set up, the LLM is asked instead, and its answers are checked against TMDb.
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
from iwanttowatch.catalog import ensure_titles, find_by_title, normalise_title
from iwanttowatch.db import utcnow
from iwanttowatch.llm import LlmError, LlmProvider
from iwanttowatch.models import ApiCache, Title
from iwanttowatch.tmdb import TmdbClient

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


AI_CACHE_FOR = timedelta(days=30)
AI_SYSTEM = """You know films from every country. Given one film, name the film it is a \
remake of, if any, and its remakes in any language. Count only official or widely \
documented remakes: not sequels, other films of the same book or play, dubbed versions, \
or films that are merely similar. Leave out anything you are unsure of; an empty answer \
is fine. Give each film's best-known title and release year. Answer with only JSON, no \
markdown, in this form:
{"original": {"title": "...", "year": 1993}, "remakes": [{"title": "...", "year": 2005}]}
Use null for "original" when the film isn't a remake."""


def ai_related_ids(session: Session, tmdb: TmdbClient, llm: LlmProvider, film: Title) -> Related:
    """Remakes and the original an LLM names for a film, for when Wikidata has none.

    Each title is matched on TMDb and kept only when its year fits (an original released
    before the film, remakes after it) and TMDb links the two: see `_linked`. The prompt
    holds the film's details only."""
    key = f"ai:related:{film.tmdb_id}"
    cached = session.scalar(
        select(ApiCache.body).where(ApiCache.key == key, ApiCache.expires_at > utcnow())
    )
    if cached is not None:
        found: Related = json.loads(cached)
        return found
    original = f" / {film.original_title}" if film.original_title != film.title else ""
    director = f", dir. {film.directors[0]['name']}" if film.directors else ""
    prompt = f"{film.title}{original} ({film.year or '?'}, {film.original_language}{director})"
    try:
        text = llm.generate(AI_SYSTEM, prompt, json_reply=True)
        answer = json.loads(text[text.index("{") : text.rindex("}") + 1])
    except (LlmError, ValueError) as error:
        log.warning("AI remakes lookup for %s failed: %s", film.tmdb_id, error)
        return {"originals": [], "remakes": []}

    def named(value: object) -> list[tuple[str, int | None]]:
        items = value if isinstance(value, list) else [value]
        return [
            (item["title"], item["year"] if isinstance(item.get("year"), int) else None)
            for item in items
            if isinstance(item, dict) and isinstance(item.get("title"), str)
        ]

    answer = answer if isinstance(answer, dict) else {}
    wanted = {
        "originals": named(answer.get("original")),
        "remakes": named(answer.get("remakes")),
    }
    matched = {
        kind: [i for name, year in names if (i := find_by_title(tmdb, name, year)[0])]
        for kind, names in wanted.items()
    }
    titles = ensure_titles(session, tmdb, matched["originals"] + matched["remakes"])
    year = film.year

    def fits(tmdb_id: int, kind: str) -> bool:
        other = titles.get(tmdb_id)
        if other is None or tmdb_id == film.tmdb_id or year is None or other.year is None:
            return False
        if kind == "originals":
            return other.year < year and _linked(other, film)
        return other.year > year and _linked(film, other)

    found = {
        "originals": sorted({i for i in matched["originals"] if fits(i, "originals")}),
        "remakes": sorted({i for i in matched["remakes"] if fits(i, "remakes")}),
    }
    values = {"body": json.dumps(found), "expires_at": utcnow() + AI_CACHE_FOR}
    session.execute(
        insert(ApiCache)
        .values(key=key, **values)
        .on_conflict_do_update(index_elements=[ApiCache.key], set_=values)
    )
    return found


def _linked(original: Title, remake: Title) -> bool:
    """Whether TMDb backs up that one film remakes the other, to catch an LLM naming a
    real but unrelated film: they share a writer or director (remakes credit the original
    story), TMDb tags the remake "remake", or they share a title."""
    people = {p["id"] for p in original.writers + original.directors}
    if people & {p["id"] for p in remake.writers + remake.directors}:
        return True
    if "remake" in {k.lower() for k in remake.keywords}:
        return True

    def names(t: Title) -> set[str]:
        return {normalise_title(n) for n in (t.title, t.original_title, *t.alternative_titles)}

    return bool(names(original) & names(remake))
