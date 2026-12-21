"""Spoiler-free audience reception summaries ("What People Say").

Combines TMDb user reviews (when available) with web-search grounding for IMDb and
broader audience reception and the configured LLM to produce a structured,
spoiler-free summary of what audiences and critics praise, what they criticize,
and who the film is best for. Results are cached on Title.audience_reception.
"""

import json
import logging
import re
from datetime import timedelta
from typing import Any
from urllib.parse import urlparse

from sqlalchemy.orm import Session

from iwanttowatch.llm import LlmError, LlmProvider, search_web_from_settings
from iwanttowatch.models import Title
from iwanttowatch.tmdb import TmdbClient, TmdbError

log = logging.getLogger(__name__)

REVIEWS_CACHE_TTL = timedelta(days=3)
MAX_TMDB_REVIEWS = 8
MAX_WEB_SNIPPETS = 5
MAX_REVIEW_CHARS = 600
MAX_PRAISED = 4
MAX_CRITICISMS = 3

CONSENSUS_VALUES = (
    "acclaimed",
    "positive",
    "mixed",
    "divisive",
    "negative",
    "insufficient",
)

_CONSENSUS_ALIASES: dict[str, str] = {
    "acclaimed": "acclaimed",
    "widely acclaimed": "acclaimed",
    "universally acclaimed": "acclaimed",
    "overwhelmingly positive": "acclaimed",
    "rave": "acclaimed",
    "positive": "positive",
    "mostly positive": "positive",
    "generally positive": "positive",
    "favorable": "positive",
    "favourable": "positive",
    "well received": "positive",
    "good": "positive",
    "mixed": "mixed",
    "mixed to positive": "mixed",
    "mixed to negative": "mixed",
    "average": "mixed",
    "lukewarm": "mixed",
    "divisive": "divisive",
    "polarizing": "divisive",
    "polarising": "divisive",
    "split": "divisive",
    "negative": "negative",
    "mostly negative": "negative",
    "generally negative": "negative",
    "unfavorable": "negative",
    "unfavourable": "negative",
    "poorly received": "negative",
    "poor": "negative",
    "insufficient": "insufficient",
    "unknown": "insufficient",
    "none": "insufficient",
    "unreleased": "insufficient",
    "too early": "insufficient",
    "not enough data": "insufficient",
}

RECEPTION_SYSTEM = """\
You summarize what audiences and critics say about a film ("What People Say") in a \
completely spoiler-free way.

Return a single JSON object (no markdown fences, no extra text) with this exact shape:
{
  "consensus": "positive",
  "summary": "2-3 concise sentences on overall audience reception without spoilers.",
  "praised": [
    "Short spoiler-free highlight of what viewers loved (under 18 words)."
  ],
  "criticisms": [
    "Short spoiler-free common criticism (under 18 words)."
  ],
  "best_for": "One short line on who tends to enjoy this film most (under 22 words)."
}

Rules:
- STRICTLY NO SPOILERS: never reveal plot twists, endings, character deaths, surprise cameos, \
or key story turns. Stick to performances, direction, tone, pacing, writing, visuals, music, \
emotional impact, and general reception.
- "consensus" must be strictly one of: "acclaimed", "positive", "mixed", "divisive", \
"negative", "insufficient".
- When TMDb reviews, IMDb / web search snippets, or live web search results are available, \
ground your summary in them — explicitly combining IMDb user review sentiment and broader \
audience/critic reception with TMDb reviews, balancing praise with criticisms fairly.
- If the film is unreleased, in post-production, or you have too little real audience \
reception to summarize honestly, set "consensus" to "insufficient", explain briefly in \
"summary" that it is too early for audience consensus, and leave "praised", "criticisms", \
and "best_for" empty. Never invent fake reception.
- Keep "praised" to 2-4 concise items and "criticisms" to 1-3 concise items (or empty if \
consensus is "insufficient")."""


def fetch_tmdb_reviews(tmdb: TmdbClient | None, tmdb_id: int) -> list[dict[str, Any]]:
    """Fetch up to MAX_TMDB_REVIEWS audience reviews from TMDb, returning [] on failure."""
    if tmdb is None:
        return []
    try:
        data = tmdb.get(
            f"/movie/{tmdb_id}/reviews",
            params={"language": "en-US", "page": 1},
            cache_for=REVIEWS_CACHE_TTL,
        )
    except TmdbError as err:
        log.debug("Could not fetch TMDb reviews for %s: %s", tmdb_id, err)
        return []
    results = data.get("results")
    if not isinstance(results, list):
        return []
    out: list[dict[str, Any]] = []
    for item in results:
        if not isinstance(item, dict):
            continue
        content = re.sub(r"\s+", " ", str(item.get("content") or "")).strip()
        if not content:
            continue
        author_details = item.get("author_details")
        rating = author_details.get("rating") if isinstance(author_details, dict) else None
        out.append(
            {
                "rating": rating if isinstance(rating, (int, float)) else None,
                "content": content[:MAX_REVIEW_CHARS],
            }
        )
        if len(out) >= MAX_TMDB_REVIEWS:
            break
    return out


MAX_DISPLAY_REVIEW_CHARS = 2000


def fetch_tmdb_reviews_detail(tmdb: TmdbClient | None, tmdb_id: int) -> list[dict[str, Any]]:
    """Fetch up to MAX_TMDB_REVIEWS TMDb reviews with author metadata for direct UI display."""
    if tmdb is None:
        return []
    try:
        data = tmdb.get(
            f"/movie/{tmdb_id}/reviews",
            params={"language": "en-US", "page": 1},
            cache_for=REVIEWS_CACHE_TTL,
        )
    except TmdbError as err:
        log.debug("Could not fetch TMDb reviews for %s: %s", tmdb_id, err)
        return []
    results = data.get("results")
    if not isinstance(results, list):
        return []
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(results):
        if not isinstance(item, dict):
            continue
        raw_content = str(item.get("content") or "").replace("\r\n", "\n").strip()
        content = re.sub(r"\n{3,}", "\n\n", raw_content)[:MAX_DISPLAY_REVIEW_CHARS].strip()
        if not content:
            continue
        author_details = item.get("author_details")
        rating = author_details.get("rating") if isinstance(author_details, dict) else None
        author = ""
        if isinstance(author_details, dict):
            author = str(author_details.get("name") or author_details.get("username") or "").strip()
        if not author:
            author = str(item.get("author") or "").strip() or "TMDb user"
        review_id = str(item.get("id") or f"tmdb-{idx}")
        created_at = str(item.get("created_at") or "").strip() or None
        url = str(item.get("url") or "").strip() or None
        out.append(
            {
                "id": review_id,
                "author": author,
                "rating": float(rating) if isinstance(rating, (int, float)) else None,
                "content": content,
                "created_at": created_at,
                "url": url,
            }
        )
        if len(out) >= MAX_TMDB_REVIEWS:
            break
    return out


def fetch_web_reception_snippets(session: Session, title: Title) -> list[dict[str, str]]:
    """Search for IMDb user reviews and audience reception via configured web search."""
    year = f" {title.year}" if title.year else ""
    query = f'"{title.title}"{year} IMDb user reviews audience reception'
    raw_results = search_web_from_settings(session, query, max_results=MAX_WEB_SNIPPETS)
    out: list[dict[str, str]] = []
    for item in raw_results:
        content = re.sub(r"\s+", " ", str(item.get("content") or "")).strip()
        heading = re.sub(r"\s+", " ", str(item.get("title") or "")).strip()
        url = str(item.get("url") or "").strip()
        text = f"{heading}: {content}" if heading and content else (content or heading)
        if not text:
            continue
        host = urlparse(url).netloc.removeprefix("www.") if url else ""
        out.append({"source": host, "content": text[:MAX_REVIEW_CHARS]})
        if len(out) >= MAX_WEB_SNIPPETS:
            break
    return out


def _normalize_consensus(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = re.sub(r"[^a-z\s-]", "", value.strip().lower()).replace("-", " ")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned in _CONSENSUS_ALIASES:
        return _CONSENSUS_ALIASES[cleaned]
    for token in CONSENSUS_VALUES:
        if token in cleaned:
            return token
    return None


def _clean_bullets(raw: Any, limit: int) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        cleaned = re.sub(r"^[•\-*]\s+", "", item.strip())
        cleaned = re.sub(r"\s+", " ", cleaned).strip()[:180]
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(cleaned)
        if len(out) >= limit:
            break
    return out


def normalize_audience_reception(raw: Any) -> dict[str, Any] | None:
    """Validate and normalize an audience reception dictionary."""
    if not isinstance(raw, dict):
        return None
    consensus = _normalize_consensus(raw.get("consensus"))
    if consensus is None:
        return None
    summary = re.sub(r"\s+", " ", str(raw.get("summary") or "")).strip()[:600]
    if not summary:
        if consensus == "insufficient":
            summary = "There isn't enough audience reception yet to summarize what people say."
        else:
            return None
    praised = [] if consensus == "insufficient" else _clean_bullets(raw.get("praised"), MAX_PRAISED)
    criticisms = (
        [] if consensus == "insufficient" else _clean_bullets(raw.get("criticisms"), MAX_CRITICISMS)
    )
    best_for = (
        ""
        if consensus == "insufficient"
        else re.sub(r"\s+", " ", str(raw.get("best_for") or "")).strip()[:220]
    )
    raw_count = raw.get("review_count")
    review_count = raw_count if isinstance(raw_count, int) and raw_count >= 0 else 0
    web_grounded = bool(raw.get("web_grounded"))
    return {
        "consensus": consensus,
        "summary": summary,
        "praised": praised,
        "criticisms": criticisms,
        "best_for": best_for,
        "review_count": review_count,
        "web_grounded": web_grounded,
    }


def _reception_prompt(
    title: Title,
    reviews: list[dict[str, Any]],
    web_snippets: list[dict[str, str]] | None = None,
) -> str:
    year = f" ({title.year})" if title.year else ""
    lines = [f"Film: {title.title}{year}"]
    if title.original_title and title.original_title != title.title:
        lines.append(f"Original title: {title.original_title}")
    if title.imdb_id:
        lines.append(f"IMDb ID: {title.imdb_id}")
    if title.original_language:
        lines.append(f"Language: {title.original_language}")
    if title.status:
        lines.append(f"Release status: {title.status}")
    if title.release_date:
        lines.append(f"Release date: {title.release_date.isoformat()}")
    if title.genres:
        lines.append(f"Genres: {', '.join(title.genres)}")
    directors = [d.get("name", "") for d in (title.directors or []) if d.get("name")]
    if directors:
        lines.append(f"Director: {', '.join(directors[:3])}")
    if title.imdb_rating is not None and title.imdb_votes:
        lines.append(f"IMDb rating: {title.imdb_rating:.1f}/10 ({title.imdb_votes:,} votes)")
    elif title.vote_average is not None and title.vote_count:
        lines.append(f"TMDb rating: {title.vote_average:.1f}/10 ({title.vote_count:,} votes)")
    if title.overview:
        lines.append(f"Overview: {title.overview[:400]}")
    if reviews:
        lines.append("")
        lines.append(f"TMDb audience reviews ({len(reviews)}):")
        for idx, rev in enumerate(reviews, start=1):
            score = f" [rated {rev['rating']}/10]" if rev["rating"] is not None else ""
            lines.append(f"{idx}.{score} {rev['content']}")
    snippets = web_snippets or []
    if snippets:
        lines.append("")
        lines.append(f"Web search snippets — IMDb & audience reception ({len(snippets)}):")
        for idx, snip in enumerate(snippets, start=1):
            src = f" [{snip['source']}]" if snip.get("source") else ""
            lines.append(f"{idx}.{src} {snip['content']}")
    lines.append("")
    if reviews or snippets:
        lines.append(
            "Also check IMDb user reviews and broader audience/critic reception via web search "
            "if available, and synthesize all sources into a balanced, spoiler-free summary."
        )
    else:
        lines.append(
            "No TMDb audience reviews were returned for this title. Search the web (if available) "
            "for IMDb user reviews and audience/critic reception, or use known real-world "
            "reception; if it is unreleased or you do not have reliable reception info, return "
            "consensus 'insufficient'."
        )
    return "\n".join(lines)


def generate_audience_reception(
    session: Session,
    title: Title,
    llm: LlmProvider,
    *,
    tmdb: TmdbClient | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """Generate and cache a spoiler-free 'What People Say' summary for a film."""
    if not force:
        cached = normalize_audience_reception(title.audience_reception)
        if cached is not None:
            return cached
    reviews = fetch_tmdb_reviews(tmdb, title.tmdb_id)
    web_snippets = fetch_web_reception_snippets(session, title)
    prompt = _reception_prompt(title, reviews, web_snippets)
    text = llm.generate(RECEPTION_SYSTEM, prompt, json_reply=True, web_search=True)
    llm_web_grounded = bool(getattr(llm, "last_call_web_grounded", False))
    try:
        answer = json.loads(text[text.index("{") : text.rindex("}") + 1])
    except ValueError as error:
        raise LlmError("The LLM's answer wasn't JSON") from error
    if isinstance(answer, dict):
        answer["review_count"] = len(reviews)
        answer["web_grounded"] = bool(web_snippets) or llm_web_grounded
    parsed = normalize_audience_reception(answer)
    if parsed is None:
        raise LlmError("The LLM's answer was missing required reception fields")
    title.audience_reception = parsed
    session.commit()
    return parsed
