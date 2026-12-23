import logging
import time
from collections import Counter, defaultdict
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select

from iwanttowatch import radarr
from iwanttowatch.api.deps import AdultUser, CurrentUser, DbSession, Tmdb
from iwanttowatch.api.library import LanguageCount
from iwanttowatch.api.reactions import SOURCE as APP_SOURCE
from iwanttowatch.api.reactions import load_title, load_title_and_availability
from iwanttowatch.api.schemas import (
    AudienceReception,
    ClashHypothesis,
    FamilyWatchability,
    ImdbScore,
    TmdbReview,
    TmdbReviewsOut,
    audience_reception_out,
    clash_hypotheses_out,
    family_watchability_out,
    imdb_score,
)
from iwanttowatch.api.streaming import (
    PlatformCount,
    TitleAvailability,
    platform_counts,
    shown_for,
    title_availability,
)
from iwanttowatch.availability import availability
from iwanttowatch.catalog import (
    backfill_title_metadata,
    ensure_title,
    ensure_titles,
    fetch_collection,
    trailer_url_for,
)
from iwanttowatch.children import (
    allowed_certificates,
    allowed_for,
    ensure_themes_note_quietly,
    generate_family_watchability,
    generate_themes_note,
    library_owners,
    region_certificates,
)
from iwanttowatch.db import utcnow
from iwanttowatch.feed import (
    ASK_FILMS,
    ASK_PICKS,
    SNOOZE,
    clear_user_rated_matches_cache,
    ensure_shortlist_recommendation,
    films_for_request,
    hidden,
    matches_content_type,
    score_single_film,
    seen,
    shortlisted,
)
from iwanttowatch.jellyfin import URL_SETTING as JELLYFIN_URL_SETTING
from iwanttowatch.llm import (
    LlmError,
    LlmProvider,
    Purpose,
    is_purpose_enabled,
    llm_order,
    provider_from_settings,
)
from iwanttowatch.models import (
    Availability,
    Explanation,
    Feedback,
    FeedBuild,
    GroupShortlistItem,
    LibraryItem,
    OpinionClash,
    Recommendation,
    ScopedFeedBuild,
    ScopedFeedItem,
    ShortlistItem,
    Title,
    User,
    UserTitle,
    get_setting,
)
from iwanttowatch.moods import moods_for
from iwanttowatch.reception import fetch_tmdb_reviews_detail, generate_audience_reception
from iwanttowatch.remakes import ai_related_ids, related_ids
from iwanttowatch.taste import (
    REACTION_FALLBACK,
    answer_clash_hypothesis,
    effective_ratings,
    explain_clash,
    explain_match,
    rating_to_reaction,
)
from iwanttowatch.tmdb import TmdbError, TmdbNotFound, client_from_settings

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")


def _require_llm(session: DbSession, purpose: Purpose, user_id: int | None = None) -> LlmProvider:
    llm = provider_from_settings(session, purpose, user_id)
    if llm is None:
        detail = (
            "This AI feature is turned off in Settings"
            if llm_order(session) and not is_purpose_enabled(session, purpose)
            else "Connect Ollama or Gemini in Settings first"
        )
        raise HTTPException(status.HTTP_409_CONFLICT, detail)
    return llm


FeedStatus = Literal["none", "queued", "building", "ready", "failed"]
FeedSort = Literal["recommended", "match", "rating", "newest", "oldest", "shortest"]
# "seen" marks the film watched (without a rating); the others are Feedback kinds.
FeedbackKind = Literal["up", "down", "dismissed", "snoozed", "seen"]


class FeedItem(BaseModel):
    tmdb_id: int
    title: str
    original_title: str
    original_language: str
    year: int | None
    release_date: date | None = None
    status: str | None = None
    runtime: int | None
    # Film certificate in the user's region, e.g. "U/A 7+" or "PG".
    certificate: str | None = None
    poster_path: str | None
    genres: list[str]
    moods: list[str]
    # Predicted percentile of the user's own ratings, 0–100.
    match: int
    reasons: list[str]
    availability: TitleAvailability
    # The user asked for more like this.
    thumbs_up: bool
    shortlisted: bool
    # Child profile IDs that have this film on their shortlist.
    assigned_children: list[int] = Field(default_factory=list)
    imdb: ImdbScore | None
    is_theatrical: bool = False
    theatrical_release_date: str | None = None


class FeedPage(BaseModel):
    status: FeedStatus
    # What a running build is doing.
    step: str | None
    error: str | None
    built_at: datetime | None
    # Recent ratings or feedback haven't reached the order yet; it changes shortly.
    rescoring: bool
    total: int
    items: list[FeedItem]
    # Languages, genres, and decades among the feed (before those filters).
    languages: list[LanguageCount]
    genres: list[str]
    # Decades among the feed (before the decade filter), newest first.
    decades: list[int]
    # Film certificates in the user's region, mildest first.
    certificates: list[str]
    # Where the feed's films can be played (before the platform filter).
    platforms: list[PlatformCount]
    # Shortlisted films the user hasn't watched yet.
    shortlist_count: int


def _sort_key(
    sort: FeedSort, rec: Recommendation | ScopedFeedItem, title: Title
) -> tuple[float | int, ...]:
    if sort == "match":
        return (-rec.score, rec.rank)
    if sort == "rating":
        public = (
            title.imdb_rating
            if title.imdb_rating is not None and title.imdb_votes
            else (title.vote_average or 0.0)
        )
        return (-public, rec.rank)
    if sort == "newest":
        day = title.release_date.toordinal() if title.release_date else 0
        return (-(title.year or 0), -day, rec.rank)
    if sort == "oldest":
        day = title.release_date.toordinal() if title.release_date else 0
        return (1 if title.year is None else 0, title.year or 0, day, rec.rank)
    if sort == "shortest":
        return (1 if not title.runtime else 0, title.runtime or 0, rec.rank)
    return (rec.rank,)


@router.get("/feed")
def read_feed(
    user: CurrentUser,
    session: DbSession,
    request: Request,
    available_only: bool = True,
    unavailable_only: bool = False,
    theatrical: bool = False,
    recently_added: bool = False,
    # "jellyfin" or TMDb provider IDs; when given, only films on one of them.
    platforms: Annotated[list[str], Query()] = [],  # noqa: B006 (FastAPI copies defaults)
    language: str | None = None,
    genre: str | None = None,
    decade: int | None = None,
    year_min: int | None = None,
    year_max: int | None = None,
    # Maximum film certificate in the user's region, e.g. "U/A 13+" or "PG-13".
    max_certificate: str | None = None,
    # Only the user's shortlist, which may hold films the feed would hide.
    shortlist: bool = False,
    # Hide films the user has already shortlisted, to browse fresh picks.
    hide_shortlisted: bool = False,
    # On a child profile, keep only films within their birth-year certificate limit.
    age_limit: bool = True,
    sort: FeedSort = "recommended",
    # Only these films, such as the AI's picks for a request.
    only: Annotated[list[int], Query(max_length=ASK_PICKS)] = [],  # noqa: B006
    # Content type filter: "movies" (default), "standup", "concerts", "all".
    content_type: str | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(24, ge=1, le=100),
) -> FeedPage:
    """The user's recommendations, best first. Films they have since watched or rated
    drop out at once; the first visit starts building the feed."""
    scope = "theatrical" if theatrical else "recently_added" if recently_added else "main"
    state: FeedBuild | ScopedFeedBuild | None
    if scope == "main":
        state = session.get(FeedBuild, user.id)
        if state is None:
            request.app.state.feed_worker.request(user.id)
            state = session.get(FeedBuild, user.id)
        rows: list[tuple[Recommendation | ScopedFeedItem, Title]] = list(
            session.execute(
                select(Recommendation, Title)
                .join(Title, Title.tmdb_id == Recommendation.tmdb_id)
                .where(Recommendation.user_id == user.id)
                .order_by(Recommendation.rank)
            ).all()
        )
    else:
        state = session.get(ScopedFeedBuild, (user.id, scope))
        if state is None:
            request.app.state.feed_worker.request(user.id, scope=scope)
            state = session.get(ScopedFeedBuild, (user.id, scope))
        rows = list(
            session.execute(
                select(ScopedFeedItem, Title)
                .join(Title, Title.tmdb_id == ScopedFeedItem.tmdb_id)
                .where(ScopedFeedItem.user_id == user.id, ScopedFeedItem.scope == scope)
                .order_by(ScopedFeedItem.rank)
            ).all()
        )
    ids = [title.tmdb_id for _, title in rows]
    watched = seen(session, user.id)
    saved = set(shortlisted(session, user.id))
    # Saving a film overrides having turned it down before.
    exclude = watched | (hidden(session, user.id) - saved)
    thumbs_up = set(
        session.scalars(
            select(Feedback.tmdb_id).where(Feedback.user_id == user.id, Feedback.kind == "up")
        )
    )
    owners = library_owners(session, user)
    library = set(
        session.scalars(
            select(LibraryItem.tmdb_id).where(
                LibraryItem.user_id.in_(owners), LibraryItem.tmdb_id.in_(ids)
            )
        )
    )
    offers = {
        row.tmdb_id: row
        for row in session.scalars(
            select(Availability).where(
                Availability.region == user.region, Availability.tmdb_id.in_(ids)
            )
        )
    }
    assigned: dict[int, list[int]] = defaultdict(list)
    for tmdb_id, child_id in session.execute(
        select(ShortlistItem.tmdb_id, ShortlistItem.user_id)
        .join(User, User.id == ShortlistItem.user_id)
        .where(User.is_child.is_(True), ShortlistItem.tmdb_id.in_(ids))
        .order_by(ShortlistItem.user_id)
    ):
        assigned[tmdb_id].append(child_id)
    listed = []
    shortlist_count = 0
    active_content_type = (
        content_type or getattr(user, "default_content_type", "movies") or "movies"
    )
    for rec, title in rows:
        if (
            title.tmdb_id in exclude
            or (
                not (shortlist and title.tmdb_id in saved)
                and not matches_content_type(title, active_content_type)
            )
            or (
                age_limit
                and title.tmdb_id not in saved
                and not allowed_for(title, user.region, user.allowed_certificates)
            )
        ):
            continue
        shortlist_count += title.tmdb_id in saved
        if (
            (shortlist and title.tmdb_id not in saved)
            or (hide_shortlisted and not shortlist and title.tmdb_id in saved)
            or (only and title.tmdb_id not in only)
        ):
            continue
        if scope == "theatrical":
            where = TitleAvailability(
                tmdb_id=title.tmdb_id,
                on_jellyfin=False,
                offers=[],
                other_offers=[],
                link=f"https://www.themoviedb.org/movie/{title.tmdb_id}/watch?locale={user.region}",
                checked_at=utcnow(),
                stale=False,
                in_theaters=True,
            )
        else:
            where = title_availability(
                title.tmdb_id,
                offers.get(title.tmdb_id),
                title.tmdb_id in library,
                user.subscriptions,
            )
        listed.append((rec, title, where))
    tmdb = client_from_settings(session, request.app.state.engine, request.app.state.tmdb_base_url)
    cert_limit = (
        allowed_certificates(user.region, max_certificate, tmdb)
        if max_certificate is not None
        else None
    )
    shown = (
        listed
        if scope == "theatrical"
        else [
            row
            for row in listed
            if shown_for(row[2], available_only, platforms, unavailable_only=unavailable_only)
        ]
    )
    languages = Counter(title.original_language for _, title, _ in shown)
    genres = Counter(g for _, title, _ in shown for g in title.genres)
    decades = sorted(
        {title.year // 10 * 10 for _, title, _ in shown if title.year is not None},
        reverse=True,
    )
    matching = [
        (rec, title, where)
        for rec, title, where in shown
        if (language is None or title.original_language == language)
        and (genre is None or genre in title.genres)
        and (decade is None or (title.year is not None and decade <= title.year < decade + 10))
        and (year_min is None or (title.year is not None and title.year >= year_min))
        and (year_max is None or (title.year is not None and title.year <= year_max))
        and allowed_for(title, user.region, cert_limit)
    ]
    if sort != "recommended":
        matching.sort(key=lambda item: _sort_key(sort, item[0], item[1]))
    top_languages = dict(languages.most_common(10))
    for code in user.languages or []:
        if languages[code] > 0 and code not in top_languages:
            top_languages[code] = languages[code]
    ordered_languages = [
        LanguageCount(language=code, count=top_languages.pop(code))
        for code in (user.languages or [])
        if code in top_languages
    ] + [LanguageCount(language=k, count=n) for k, n in top_languages.items()]
    return FeedPage(
        status=cast(FeedStatus, state.status) if state and state.status else "none",
        step=state.step if state else None,
        error=state.error if state else None,
        built_at=state.built_at.replace(tzinfo=UTC) if state and state.built_at else None,
        rescoring=request.app.state.feed_worker.rescoring(user.id) if scope == "main" else False,
        total=len(matching),
        items=[
            FeedItem(
                tmdb_id=title.tmdb_id,
                title=title.title,
                original_title=title.original_title,
                original_language=title.original_language,
                year=title.year,
                release_date=title.release_date,
                status=title.status,
                runtime=title.runtime,
                certificate=(title.certifications or {}).get(user.region),
                poster_path=title.poster_path,
                genres=title.genres,
                moods=moods_for(title),
                match=round(rec.score * 100),
                reasons=rec.reasons,
                availability=where,
                thumbs_up=title.tmdb_id in thumbs_up,
                shortlisted=title.tmdb_id in saved,
                assigned_children=assigned[title.tmdb_id],
                imdb=imdb_score(title),
                is_theatrical=scope == "theatrical",
                theatrical_release_date=(
                    title.release_date.isoformat()
                    if scope == "theatrical" and title.release_date
                    else None
                ),
            )
            for rec, title, where in matching[offset : offset + limit]
        ],
        languages=ordered_languages,
        genres=[g for g, _ in genres.most_common(12)],
        decades=decades,
        certificates=region_certificates(user.region, tmdb),
        platforms=[]
        if scope == "theatrical"
        else platform_counts([where for _, _, where in listed]),
        shortlist_count=shortlist_count,
    )


class AskBody(BaseModel):
    # What the user is in the mood for, in their own words.
    text: str = Field(min_length=1, max_length=200, pattern=r"\S")


class AskPick(BaseModel):
    tmdb_id: int
    # How the film fits the request, in the AI's words.
    why: str


class AskAnswer(BaseModel):
    # Up to 12 films that fit, best fit first; show them with GET /feed?only=….
    picks: list[AskPick]
    # How many films from the top of the filtered feed the AI chose from.
    considered: int


@router.post("/feed/ask")
def ask_feed(
    body: AskBody,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    available_only: bool = True,
    unavailable_only: bool = False,
    platforms: Annotated[list[str], Query()] = [],  # noqa: B006
    language: str | None = None,
    genre: str | None = None,
    decade: int | None = None,
    year_min: int | None = None,
    year_max: int | None = None,
    max_certificate: str | None = None,
    shortlist: bool = False,
    hide_shortlisted: bool = False,
    age_limit: bool = True,
    content_type: str | None = None,
) -> AskAnswer:
    """Ask the configured LLM which films near the top of the feed, with the same
    filters, fit a request such as "a light Malayalam comedy under 2 hours"."""
    llm = _require_llm(session, "ask", user.id)
    page = read_feed(
        user,
        session,
        request,
        available_only=available_only,
        unavailable_only=unavailable_only,
        platforms=platforms,
        language=language,
        genre=genre,
        decade=decade,
        year_min=year_min,
        year_max=year_max,
        max_certificate=max_certificate,
        shortlist=shortlist,
        hide_shortlisted=hide_shortlisted,
        age_limit=age_limit,
        sort="recommended",
        only=[],
        content_type=content_type,
        offset=0,
        limit=ASK_FILMS,
    )
    if not page.items:
        return AskAnswer(picks=[], considered=0)
    found = session.scalars(select(Title).where(Title.tmdb_id.in_(i.tmdb_id for i in page.items)))
    titles = {t.tmdb_id: t for t in found}
    try:
        fits = films_for_request(llm, body.text.strip(), [titles[i.tmdb_id] for i in page.items])
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return AskAnswer(
        picks=[AskPick(tmdb_id=i, why=why) for i, why in fits.items()],
        considered=len(page.items),
    )


@router.post("/feed/refresh", status_code=status.HTTP_202_ACCEPTED)
def refresh_feed(
    user: CurrentUser,
    request: Request,
    language: str | None = None,
    genre: str | None = None,
    content_type: str | None = None,
    theatrical: bool = False,
    recently_added: bool = False,
) -> Response:
    scope = "theatrical" if theatrical else "recently_added" if recently_added else "main"
    request.app.state.feed_worker.request(
        user.id,
        language=language,
        genre=genre,
        content_type=content_type,
        scope=scope,
        force_refresh=(scope != "main"),
    )
    return Response(status_code=status.HTTP_202_ACCEPTED)


class FeedbackUpdate(BaseModel):
    kind: FeedbackKind


class FeedbackOut(BaseModel):
    tmdb_id: int
    kind: FeedbackKind
    # When a snoozed film comes back to the feed.
    until: datetime | None


@router.put("/titles/{tmdb_id}/feedback")
def give_feedback(
    tmdb_id: int, body: FeedbackUpdate, user: CurrentUser, session: DbSession, request: Request
) -> FeedbackOut:
    """Thumbs up or down, not interested, not now (for 30 days), or seen it. Only the
    latest applies; the feed is rescored shortly after."""
    load_title(session, request, tmdb_id)
    entry = session.get(Feedback, (user.id, tmdb_id))
    until = None
    if body.kind == "seen":
        if entry is not None:
            session.delete(entry)
        watched = session.scalar(
            select(UserTitle).where(
                UserTitle.user_id == user.id,
                UserTitle.tmdb_id == tmdb_id,
                UserTitle.source == APP_SOURCE,
            )
        )
        if watched is None:
            watched = UserTitle(user_id=user.id, tmdb_id=tmdb_id, source=APP_SOURCE)
            session.add(watched)
        watched.watched = True
        watched.watched_at = watched.watched_at or date.today()
    else:
        if entry is None:
            entry = Feedback(user_id=user.id, tmdb_id=tmdb_id)
            session.add(entry)
        until = utcnow() + SNOOZE if body.kind == "snoozed" else None
        entry.kind, entry.until, entry.created_at = body.kind, until, utcnow()
    session.commit()
    request.app.state.feed_worker.rescore_soon(user.id)
    return FeedbackOut(tmdb_id=tmdb_id, kind=body.kind, until=until)


@router.delete("/titles/{tmdb_id}/feedback", status_code=status.HTTP_204_NO_CONTENT)
def undo_feedback(
    tmdb_id: int, user: CurrentUser, session: DbSession, request: Request
) -> Response:
    """Take back feedback, including "seen it" as long as the film wasn't rated."""
    entry = session.get(Feedback, (user.id, tmdb_id))
    if entry is not None:
        session.delete(entry)
    watched = session.scalar(
        select(UserTitle).where(
            UserTitle.user_id == user.id,
            UserTitle.tmdb_id == tmdb_id,
            UserTitle.source == APP_SOURCE,
            UserTitle.reaction.is_(None),
        )
    )
    if watched is not None:
        session.delete(watched)
    session.commit()
    request.app.state.feed_worker.rescore_soon(user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/titles/{tmdb_id}/shortlist", status_code=status.HTTP_204_NO_CONTENT)
def add_to_shortlist(
    tmdb_id: int, user: CurrentUser, session: DbSession, request: Request, tmdb: Tmdb
) -> Response:
    """Save a film to choose from later; it stays in the feed with its match."""
    title = load_title_and_availability(session, request, tmdb, tmdb_id, user.region)
    if session.get(ShortlistItem, (user.id, tmdb_id)) is None:
        session.add(ShortlistItem(user_id=user.id, tmdb_id=tmdb_id))
        session.commit()
        # Films from search or Watch together join the feed's candidates immediately.
        if (
            not ensure_shortlist_recommendation(session, user, tmdb_id)
            and session.get(Recommendation, (user.id, tmdb_id)) is None
        ):
            request.app.state.feed_worker.rescore_soon(user.id)
        radarr.auto_sync_if_unstreamable(session, tmdb, user, tmdb_id, title)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/titles/{tmdb_id}/shortlist", status_code=status.HTTP_204_NO_CONTENT)
def remove_from_shortlist(tmdb_id: int, user: CurrentUser, session: DbSession) -> Response:
    entry = session.get(ShortlistItem, (user.id, tmdb_id))
    if entry is not None:
        session.delete(entry)
        session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class SeenStatus(BaseModel):
    # The user's rating out of 10, and their reaction when they rated it here; both are
    # None for a film watched without a rating.
    rating: float | None
    reaction: str | None


class RadarrMovieStatus(BaseModel):
    configured: bool
    movie_id: int | None = None
    title: str | None = None
    has_file: bool = False
    monitored: bool = False
    is_available: bool = False
    status: str | None = None
    radarr_url: str | None = None
    error: str | None = None


class RadarrShortlistItemStatus(BaseModel):
    tmdb_id: int
    title: str
    year: int | None = None
    status: str
    detail: str | None = None


class RadarrShortlistStatus(BaseModel):
    configured: bool
    auto_sync: bool
    scope: str
    total_shortlisted: int
    unstreamable_count: int
    to_request_count: int
    downloading_count: int
    downloaded_count: int
    available_count: int
    failed_count: int = 0
    items: list[RadarrShortlistItemStatus]


class RadarrShortlistSyncRequest(BaseModel):
    scope: str = "user"
    tmdb_ids: list[int] | None = None


class RadarrShortlistSyncResponse(BaseModel):
    configured: bool
    scope: str
    total_shortlisted: int
    unstreamable_count: int
    requested_count: int
    downloading_count: int
    downloaded_count: int
    available_count: int
    failed_count: int
    items: list[RadarrShortlistItemStatus]


class PersonRef(BaseModel):
    id: int
    name: str
    profile_path: str | None = None


def _person_refs(entries: list[dict[str, Any]]) -> list[PersonRef]:
    return [
        PersonRef(
            id=p["id"],
            name=p["name"],
            profile_path=p.get("profile_path") or None,
        )
        for p in entries
        if isinstance(p, dict) and p.get("name") and p.get("id") is not None
    ]


class TitleCollection(BaseModel):
    id: int
    name: str


class TitleDetail(BaseModel):
    tmdb_id: int
    title: str
    original_title: str
    original_language: str
    year: int | None
    release_date: date | None = None
    status: str | None = None
    runtime: int | None
    # Film certificate in the user's region, e.g. "U/A 7+" or "PG".
    certificate: str | None = None
    poster_path: str | None
    backdrop_path: str | None = None
    overview: str
    tagline: str
    genres: list[str]
    moods: list[str]
    directors: list[PersonRef]
    cast: list[PersonRef]
    # How well the film suits the user, scored like the feed's films; None once seen.
    match: int | None
    reasons: list[str]
    # Set when the user has watched or rated the film.
    seen: SeenStatus | None = None
    availability: TitleAvailability
    # Opens the film in the Jellyfin web app, when it's in the user's libraries.
    jellyfin_url: str | None
    # Direct YouTube watch URL for the film's trailer when TMDb has one.
    trailer_url: str | None = None
    # TMDb movie series (collection) this film belongs to, if any.
    collection: TitleCollection | None = None
    imdb: ImdbScore | None
    # Optional AI-written note on the film's themes and values for parents.
    themes_note: str | None = None
    # Optional AI-assessed family watchability score and content advisories.
    family_watchability: FamilyWatchability | None = None
    # Optional AI-summarized spoiler-free audience reception ("What People Say").
    audience_reception: AudienceReception | None = None
    shortlisted: bool = False
    # Child profile IDs that have this film on their shortlist.
    assigned_children: list[int] = Field(default_factory=list)
    # The AI's answer to "Why this?", once the user has asked.
    explanation: str | None = None
    # The AI's explanation of conflicting opinions, once asked.
    clash: str | None = None
    # Structured yes/no hypotheses for why the user's opinion clashed with consensus.
    clash_hypotheses: list[ClashHypothesis] = Field(default_factory=list)
    # Status in Radarr when connected.
    radarr: RadarrMovieStatus | None = None


def _match_and_reasons(
    session: DbSession,
    user: User,
    title: Title,
    watched: bool,
    timings: dict[str, float] | None = None,
) -> tuple[int | None, list[str]]:
    rec = session.get(Recommendation, (user.id, title.tmdb_id))
    match, reasons = (round(rec.score * 100), rec.reasons) if rec else (None, [])
    if timings is not None:
        timings["match_rescored"] = 0.0
    if rec is None and not watched:
        if timings is not None:
            timings["match_rescored"] = 1.0
        # Not in the feed, such as a film the user searched for: score it with the
        # feed's films, so its match means the same, without adding it to the feed.
        scored = score_single_film(session, user, title.tmdb_id)
        if scored is not None:
            score_val, reasons = scored
            match = round(score_val * 100)
    return (match, reasons)


def _title_detail(
    session: DbSession,
    user: User,
    tmdb: Tmdb,
    title: Title,
    *,
    include_radarr: bool = True,
    timings: dict[str, float] | None = None,
) -> TitleDetail:
    owners = library_owners(session, user)
    t_avail = time.perf_counter() if timings is not None else 0.0
    offers = availability(session, tmdb, [title.tmdb_id], user.region).get(title.tmdb_id)
    if timings is not None:
        timings["availability_ms"] = (time.perf_counter() - t_avail) * 1000
    item_id = session.scalar(
        select(LibraryItem.item_id).where(
            LibraryItem.user_id.in_(owners), LibraryItem.tmdb_id == title.tmdb_id
        )
    )
    assigned = list(
        session.scalars(
            select(ShortlistItem.user_id)
            .join(User, User.id == ShortlistItem.user_id)
            .where(User.is_child.is_(True), ShortlistItem.tmdb_id == title.tmdb_id)
            .order_by(ShortlistItem.user_id)
        )
    )
    jellyfin = get_setting(session, JELLYFIN_URL_SETTING)
    effective = effective_ratings(user.id)
    rated = session.execute(
        select(effective.c.rating, effective.c.reaction).where(effective.c.tmdb_id == title.tmdb_id)
    ).first()
    watched = rated is not None or title.tmdb_id in seen(session, user.id)
    t_match = time.perf_counter() if timings is not None else 0.0
    match, reasons = _match_and_reasons(session, user, title, watched, timings=timings)
    if timings is not None:
        timings["match_ms"] = (time.perf_counter() - t_match) * 1000

    radarr_status: RadarrMovieStatus | None = None
    if include_radarr:
        t_radarr = time.perf_counter() if timings is not None else 0.0
        radarr_info = radarr.movie_status(session, title.tmdb_id)
        if timings is not None:
            timings["radarr_ms"] = (time.perf_counter() - t_radarr) * 1000
        if radarr_info.get("configured"):
            radarr_status = RadarrMovieStatus(**radarr_info)
    elif timings is not None:
        timings["radarr_ms"] = 0.0

    return TitleDetail(
        tmdb_id=title.tmdb_id,
        title=title.title,
        original_title=title.original_title,
        original_language=title.original_language,
        year=title.year,
        release_date=title.release_date,
        status=title.status,
        runtime=title.runtime,
        certificate=(title.certifications or {}).get(user.region),
        poster_path=title.poster_path,
        backdrop_path=title.backdrop_path or None,
        overview=title.overview,
        tagline=title.tagline,
        genres=title.genres,
        moods=moods_for(title),
        directors=_person_refs(title.directors),
        cast=_person_refs(title.cast[:8]),
        match=match,
        reasons=reasons,
        seen=(
            SeenStatus(
                rating=rated.rating,
                reaction=rated.reaction
                or (rating_to_reaction(rated.rating) if rated.rating is not None else None),
            )
            if rated
            else SeenStatus(rating=None, reaction=None)
            if watched
            else None
        ),
        availability=title_availability(
            title.tmdb_id, offers, item_id is not None, user.subscriptions, with_others=True
        ),
        jellyfin_url=f"{jellyfin}/web/#/details?id={item_id}" if jellyfin and item_id else None,
        trailer_url=trailer_url_for(title),
        collection=(
            TitleCollection(id=title.collection_id, name=title.collection_name)
            if title.collection_id and title.collection_id > 0 and title.collection_name
            else None
        ),
        imdb=imdb_score(title),
        themes_note=title.themes_note,
        family_watchability=family_watchability_out(title.family_watchability),
        audience_reception=audience_reception_out(title.audience_reception),
        shortlisted=session.get(ShortlistItem, (user.id, title.tmdb_id)) is not None,
        assigned_children=assigned,
        explanation=explained.text
        if (explained := session.get(Explanation, (user.id, title.tmdb_id)))
        else None,
        clash=clashed.text
        if (clashed := session.get(OpinionClash, (user.id, title.tmdb_id)))
        else None,
        clash_hypotheses=clash_hypotheses_out(clashed.hypotheses) if clashed else [],
        radarr=radarr_status,
    )


@router.get("/titles/shortlist/radarr")
def read_shortlist_radarr_status(
    user: AdultUser, session: DbSession, tmdb: Tmdb, scope: str = "user"
) -> RadarrShortlistStatus:
    """Inspect shortlisted films and their streaming availability and Radarr status."""
    data = radarr.inspect_shortlist_sync(session, tmdb, user, scope=scope)
    return RadarrShortlistStatus(**data)


@router.post("/titles/shortlist/radarr")
def batch_request_shortlist_radarr(
    user: AdultUser,
    session: DbSession,
    tmdb: Tmdb,
    body: RadarrShortlistSyncRequest | None = None,
) -> RadarrShortlistSyncResponse:
    """Batch request unstreamable shortlisted films into Radarr."""
    scope = body.scope if body else "user"
    tmdb_ids = body.tmdb_ids if body else None
    try:
        data = radarr.batch_sync_shortlist(session, tmdb, user, scope=scope, tmdb_ids=tmdb_ids)
    except radarr.RadarrError as error:
        raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
    return RadarrShortlistSyncResponse(**data)


@router.get("/titles/{tmdb_id}")
def read_title(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    include_radarr: bool = True,
) -> TitleDetail:
    from iwanttowatch.api.settings import DEBUG_PROFILING_SETTING

    debug = (
        bool(getattr(request.app.state, "debug", False))
        or get_setting(session, DEBUG_PROFILING_SETTING) == "on"
    )
    timings: dict[str, float] | None = {} if debug else None
    t_total = time.perf_counter() if debug else 0.0

    title = load_title_and_availability(
        session, request, tmdb, tmdb_id, user.region, timings=timings
    )
    backfill_title_metadata(session, tmdb, title)
    if user.is_child:
        ensure_themes_note_quietly(session, title, user.id)
    detail = _title_detail(
        session, user, tmdb, title, include_radarr=include_radarr, timings=timings
    )
    if timings is not None:
        total_ms = (time.perf_counter() - t_total) * 1000
        match_mode = "rescore" if timings.get("match_rescored") else "cached"
        log.info(
            "PROFILE GET /api/v1/titles/%s total=%.1fms parallel_tmdb=%.1fms load=%.1fms "
            "(tmdb=%.1fms imdb=%.1fms) avail=%.1fms match=%.1fms(%s) radarr=%.1fms",
            tmdb_id,
            total_ms,
            timings.get("parallel_tmdb_ms", 0.0),
            timings.get("load_title_ms", 0.0),
            timings.get("tmdb_fetch_ms", 0.0),
            timings.get("imdb_ms", 0.0),
            timings.get("availability_ms", 0.0),
            timings.get("match_ms", 0.0),
            match_mode,
            timings.get("radarr_ms", 0.0),
        )
    return detail


class RelatedFilm(BaseModel):
    tmdb_id: int
    title: str
    year: int | None
    original_language: str
    poster_path: str | None


class RelatedFilms(BaseModel):
    # Films this one is a remake of, and films remade from it, oldest first.
    originals: list[RelatedFilm]
    remakes: list[RelatedFilm]
    # True when an AI model named these because Wikidata had none.
    suggested_by_ai: bool = False


@router.get("/titles/{tmdb_id}/remakes")
def read_title_remakes(
    tmdb_id: int, user: CurrentUser, session: DbSession, tmdb: Tmdb
) -> RelatedFilms:
    """The films this one remakes and its remakes, in any language."""
    related = related_ids(session, tmdb_id)
    session.commit()
    suggested_by_ai = False
    if not related["originals"] and not related["remakes"]:
        llm = provider_from_settings(session, "remakes", user.id)
        film = ensure_titles(session, tmdb, [tmdb_id]).get(tmdb_id) if llm else None
        if llm and film:
            session.commit()
            related = ai_related_ids(session, tmdb, llm, film)
            session.commit()
            suggested_by_ai = bool(related["originals"] or related["remakes"])
    titles = ensure_titles(session, tmdb, related["originals"] + related["remakes"])
    session.commit()

    def films(ids: list[int]) -> list[RelatedFilm]:
        shown = sorted(
            (
                titles[i]
                for i in ids
                if i in titles and allowed_for(titles[i], user.region, user.allowed_certificates)
            ),
            key=lambda t: (t.year or 9999, t.title),
        )
        return [
            RelatedFilm(
                tmdb_id=t.tmdb_id,
                title=t.title,
                year=t.year,
                original_language=t.original_language,
                poster_path=t.poster_path,
            )
            for t in shown
        ]

    return RelatedFilms(
        originals=films(related["originals"]),
        remakes=films(related["remakes"]),
        suggested_by_ai=suggested_by_ai,
    )


class SeriesFilm(BaseModel):
    tmdb_id: int
    title: str
    original_title: str
    original_language: str
    year: int | None = None
    release_date: date | None = None
    poster_path: str | None = None
    overview: str = ""
    vote_average: float | None = None
    imdb: ImdbScore | None = None
    match: int | None = None
    seen: SeenStatus | None = None
    shortlisted: bool = False
    on_jellyfin: bool = False
    streaming_services: list[str] = Field(default_factory=list)
    is_current: bool = False


class MovieSeries(BaseModel):
    collection_id: int | None = None
    name: str | None = None
    overview: str | None = None
    poster_path: str | None = None
    backdrop_path: str | None = None
    parts: list[SeriesFilm] = Field(default_factory=list)


def _parse_iso_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


@router.get("/titles/{tmdb_id}/series")
def read_title_series(
    tmdb_id: int, user: CurrentUser, session: DbSession, tmdb: Tmdb
) -> MovieSeries:
    """Other movies in the same TMDb collection / movie series, in release order."""
    title = session.get(Title, tmdb_id)
    if title is None:
        try:
            title = ensure_title(session, tmdb, tmdb_id)
            session.commit()
        except TmdbNotFound as error:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Title not found") from error
        except TmdbError:
            return MovieSeries()
    else:
        backfill_title_metadata(session, tmdb, title)

    if not title.collection_id or title.collection_id <= 0:
        return MovieSeries()

    try:
        coll = fetch_collection(tmdb, title.collection_id)
    except TmdbError:
        return MovieSeries()

    raw_by_id: dict[int, dict[str, Any]] = {}
    for entry in coll.get("parts") or []:
        if not isinstance(entry, dict):
            continue
        pid = entry.get("id")
        if isinstance(pid, int) and pid > 0 and pid not in raw_by_id:
            raw_by_id[pid] = entry

    part_ids = list(raw_by_id.keys())
    if not part_ids:
        return MovieSeries()

    if user.allowed_certificates is not None:
        cached_titles = ensure_titles(session, tmdb, part_ids)
        session.commit()
        part_ids = [
            pid
            for pid in part_ids
            if pid in cached_titles
            and allowed_for(cached_titles[pid], user.region, user.allowed_certificates)
        ]
    else:
        cached_titles = {
            t.tmdb_id: t for t in session.scalars(select(Title).where(Title.tmdb_id.in_(part_ids)))
        }

    if not part_ids:
        return MovieSeries()

    owners = library_owners(session, user)
    jellyfin_ids = set(
        session.scalars(
            select(LibraryItem.tmdb_id).where(
                LibraryItem.user_id.in_(owners), LibraryItem.tmdb_id.in_(part_ids)
            )
        )
    )
    shortlist_ids = set(
        session.scalars(
            select(ShortlistItem.tmdb_id).where(
                ShortlistItem.user_id == user.id, ShortlistItem.tmdb_id.in_(part_ids)
            )
        )
    )
    recs = {
        row.tmdb_id: round(row.score * 100)
        for row in session.scalars(
            select(Recommendation).where(
                Recommendation.user_id == user.id, Recommendation.tmdb_id.in_(part_ids)
            )
        )
    }
    effective = effective_ratings(user.id)
    rated_map = {
        row.tmdb_id: row
        for row in session.execute(
            select(effective.c.tmdb_id, effective.c.rating, effective.c.reaction).where(
                effective.c.tmdb_id.in_(part_ids)
            )
        )
    }
    seen_ids = seen(session, user.id)

    avail_map: dict[int, list[str]] = {}
    if user.subscriptions:
        subs = set(user.subscriptions)
        for av in session.scalars(
            select(Availability).where(
                Availability.tmdb_id.in_(part_ids), Availability.region == user.region
            )
        ):
            services = list(
                dict.fromkeys(
                    o["name"]
                    for o in av.offers
                    if isinstance(o.get("provider_id"), int)
                    and o["provider_id"] in subs
                    and o.get("kind") in ("flatrate", "free", "ads")
                    and o.get("name")
                )
            )
            if services:
                avail_map[av.tmdb_id] = services

    parts: list[SeriesFilm] = []
    for pid in part_ids:
        raw = raw_by_id[pid]
        cached = cached_titles.get(pid)
        release = cached.release_date if cached else _parse_iso_date(raw.get("release_date"))
        year = cached.year if cached else (release.year if release else None)
        rated = rated_map.get(pid)
        is_watched = rated is not None or pid in seen_ids
        seen_status = (
            SeenStatus(
                rating=rated.rating,
                reaction=rated.reaction
                or (rating_to_reaction(rated.rating) if rated.rating is not None else None),
            )
            if rated
            else SeenStatus(rating=None, reaction=None)
            if is_watched
            else None
        )
        vote_avg = cached.vote_average if cached else raw.get("vote_average")
        if isinstance(vote_avg, (int, float)) and vote_avg > 0:
            clean_vote_avg: float | None = round(float(vote_avg), 1)
        else:
            clean_vote_avg = None
        parts.append(
            SeriesFilm(
                tmdb_id=pid,
                title=(cached.title if cached else None)
                or str(raw.get("title") or raw.get("original_title") or ""),
                original_title=(cached.original_title if cached else None)
                or str(raw.get("original_title") or raw.get("title") or ""),
                original_language=(cached.original_language if cached else None)
                or str(raw.get("original_language") or ""),
                year=year,
                release_date=release,
                poster_path=(cached.poster_path if cached else None) or raw.get("poster_path"),
                overview=(cached.overview if cached else None) or str(raw.get("overview") or ""),
                vote_average=clean_vote_avg,
                imdb=imdb_score(cached) if cached else None,
                match=None if is_watched else recs.get(pid),
                seen=seen_status,
                shortlisted=pid in shortlist_ids,
                on_jellyfin=pid in jellyfin_ids,
                streaming_services=avail_map.get(pid, []),
                is_current=pid == tmdb_id,
            )
        )

    parts.sort(key=lambda p: (p.release_date is None, p.release_date or date.max, p.title))
    coll_name = str(coll.get("name") or title.collection_name or "").strip() or None
    coll_overview = str(coll.get("overview") or "").strip() or None
    return MovieSeries(
        collection_id=title.collection_id,
        name=coll_name,
        overview=coll_overview,
        poster_path=coll.get("poster_path"),
        backdrop_path=coll.get("backdrop_path"),
        parts=parts,
    )


@router.get("/titles/{tmdb_id}/radarr")
def read_title_radarr(
    tmdb_id: int, user: AdultUser, session: DbSession, request: Request
) -> RadarrMovieStatus:
    """Query Radarr for this movie's current download/monitoring status."""
    from iwanttowatch.api.settings import DEBUG_PROFILING_SETTING

    debug = (
        bool(getattr(request.app.state, "debug", False))
        or get_setting(session, DEBUG_PROFILING_SETTING) == "on"
    )
    t0 = time.perf_counter() if debug else 0.0
    info = radarr.movie_status(session, tmdb_id)
    if debug:
        log.info(
            "PROFILE GET /api/v1/titles/%s/radarr total=%.1fms configured=%s",
            tmdb_id,
            (time.perf_counter() - t0) * 1000,
            info.get("configured", False),
        )
    return RadarrMovieStatus(**info)


@router.post("/titles/{tmdb_id}/themes")
def write_title_themes(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    force: bool = False,
) -> TitleDetail:
    """Ask the configured LLM to write a 'themes and values' note for this film."""
    title = load_title(session, request, tmdb_id)
    llm = _require_llm(session, "themes", user.id)
    try:
        generate_themes_note(session, title, llm, user_id=user.id, force=force)
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return _title_detail(session, user, tmdb, title)


@router.post("/titles/{tmdb_id}/watchability")
def analyze_title_watchability(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    force: bool = False,
) -> TitleDetail:
    """Ask the configured LLM to assess family watchability and content advisories."""
    title = load_title(session, request, tmdb_id)
    llm = _require_llm(session, "watchability", user.id)
    try:
        generate_family_watchability(session, title, llm, force=force)
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return _title_detail(session, user, tmdb, title)


@router.get("/titles/{tmdb_id}/reviews")
def read_title_reviews(tmdb_id: int, _user: CurrentUser, tmdb: Tmdb) -> TmdbReviewsOut:
    """Return cached TMDb audience reviews for this film without calling an LLM."""
    raw = fetch_tmdb_reviews_detail(tmdb, tmdb_id)
    return TmdbReviewsOut(reviews=[TmdbReview.model_validate(item) for item in raw])


@router.post("/titles/{tmdb_id}/reception")
def analyze_title_reception(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    force: bool = False,
) -> TitleDetail:
    """Ask the configured LLM for a spoiler-free 'What People Say' audience summary."""
    title = load_title(session, request, tmdb_id)
    llm = _require_llm(session, "reception", user.id)
    try:
        generate_audience_reception(session, title, llm, tmdb=tmdb, force=force)
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return _title_detail(session, user, tmdb, title)


@router.post("/titles/{tmdb_id}/why")
def explain_title(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    force: bool = False,
) -> TitleDetail:
    """Ask the configured LLM how well this film fits the user's taste; asked once."""
    title = load_title(session, request, tmdb_id)
    llm = _require_llm(session, "why", user.id)
    effective = effective_ratings(user.id)
    rated = session.execute(
        select(effective.c.rating, effective.c.reaction).where(effective.c.tmdb_id == title.tmdb_id)
    ).first()
    watched = rated is not None or title.tmdb_id in seen(session, user.id)
    _, reasons = _match_and_reasons(session, user, title, watched)
    try:
        explain_match(session, user.id, title, llm, reasons=reasons, force=force)
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return _title_detail(session, user, tmdb, title)


@router.post("/titles/{tmdb_id}/clash")
def explain_title_clash(
    tmdb_id: int,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
    refresh: bool = False,
) -> TitleDetail:
    """Ask the configured LLM to propose hypotheses for why the user's opinion conflicts."""
    title = load_title(session, request, tmdb_id)
    llm = _require_llm(session, "clash", user.id)
    effective = effective_ratings(user.id)
    rated = session.execute(select(effective).where(effective.c.tmdb_id == title.tmdb_id)).first()
    if rated is None or (rated.rating is None and rated.reaction is None):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Rate this film first to analyze conflicting opinions"
        )
    user_rating = (
        float(rated.rating)
        if rated.rating is not None
        else (REACTION_FALLBACK.get(rated.reaction, 7.5) if rated.reaction else None)
    )
    if user_rating is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Rate this film first to analyze conflicting opinions"
        )
    try:
        explain_clash(
            session,
            user.id,
            title,
            user_rating=user_rating,
            reaction=rated.reaction,
            tags=rated.tags or [],
            note=rated.note,
            llm=llm,
            refresh=refresh,
        )
    except LlmError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(error)) from error
    return _title_detail(session, user, tmdb, title)


class ClashHypothesisAnswer(BaseModel):
    answer: bool | None


class ClashHypothesisAnswerResponse(BaseModel):
    clash_hypotheses: list[ClashHypothesis]
    effect: str | None = None
    tags: list[str]


@router.post("/titles/{tmdb_id}/clash/{hypothesis_id}")
def answer_title_clash_hypothesis(
    tmdb_id: int,
    hypothesis_id: str,
    body: ClashHypothesisAnswer,
    user: CurrentUser,
    session: DbSession,
    request: Request,
) -> ClashHypothesisAnswerResponse:
    """Record a Yes/No answer on a clash hypothesis and update the user's taste signals."""
    title = load_title(session, request, tmdb_id)
    try:
        updated, effect = answer_clash_hypothesis(
            session, user.id, title, hypothesis_id, body.answer
        )
    except LookupError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error

    clear_user_rated_matches_cache(user.id)
    request.app.state.feed_worker.rescore_soon(user.id)

    effective = effective_ratings(user.id)
    rated = session.execute(select(effective).where(effective.c.tmdb_id == tmdb_id)).first()
    tags = list(rated.tags or []) if rated is not None else []
    return ClashHypothesisAnswerResponse(
        clash_hypotheses=clash_hypotheses_out(updated),
        effect=effect,
        tags=tags,
    )


class BatchShortlistRequest(BaseModel):
    tmdb_ids: list[int] = Field(min_length=1, max_length=200)
    save: bool = True
    scope: Literal["user", "group"] = "user"


class BatchActionResponse(BaseModel):
    updated_count: int
    failed_count: int
    errors: list[str] = Field(default_factory=list)


class BatchRadarrRequest(BaseModel):
    tmdb_ids: list[int] = Field(min_length=1, max_length=200)


class BatchRadarrResponse(BaseModel):
    queued_count: int
    failed_count: int
    errors: list[str] = Field(default_factory=list)


@router.post("/titles/batch/shortlist", response_model=BatchActionResponse)
def batch_shortlist(
    body: BatchShortlistRequest,
    user: CurrentUser,
    session: DbSession,
    request: Request,
    tmdb: Tmdb,
) -> BatchActionResponse:
    """Add or remove multiple films on the user's or household group's shortlist."""
    unique_ids = list(dict.fromkeys(body.tmdb_ids))
    if not body.save:
        if body.scope == "group":
            result = session.execute(
                delete(GroupShortlistItem).where(GroupShortlistItem.tmdb_id.in_(unique_ids))
            )
        else:
            result = session.execute(
                delete(ShortlistItem).where(
                    ShortlistItem.user_id == user.id, ShortlistItem.tmdb_id.in_(unique_ids)
                )
            )
        session.commit()
        removed = int(getattr(result, "rowcount", 0) or 0)
        return BatchActionResponse(updated_count=removed, failed_count=0, errors=[])

    updated_count = 0
    errors: list[str] = []
    needs_rescore = False

    for tmdb_id in unique_ids:
        try:
            title = load_title_and_availability(session, request, tmdb, tmdb_id, user.region)
        except HTTPException as err:
            errors.append(f"TMDb {tmdb_id}: {err.detail}")
            continue

        if body.scope == "group":
            if session.get(GroupShortlistItem, tmdb_id) is None:
                session.add(GroupShortlistItem(tmdb_id=tmdb_id, added_by=user.id))
                session.commit()
                radarr.auto_sync_if_unstreamable(session, tmdb, user, tmdb_id, title)
            updated_count += 1
        else:
            if session.get(ShortlistItem, (user.id, tmdb_id)) is None:
                session.add(ShortlistItem(user_id=user.id, tmdb_id=tmdb_id))
                session.commit()
                if (
                    not ensure_shortlist_recommendation(session, user, tmdb_id)
                    and session.get(Recommendation, (user.id, tmdb_id)) is None
                ):
                    needs_rescore = True
                radarr.auto_sync_if_unstreamable(session, tmdb, user, tmdb_id, title)
            updated_count += 1

    if needs_rescore:
        request.app.state.feed_worker.rescore_soon(user.id)

    return BatchActionResponse(
        updated_count=updated_count,
        failed_count=len(errors),
        errors=errors,
    )


@router.post("/titles/batch/radarr", response_model=BatchRadarrResponse)
def batch_download_via_radarr(
    body: BatchRadarrRequest,
    user: AdultUser,
    session: DbSession,
    request: Request,
) -> BatchRadarrResponse:
    """Queue multiple movies for download via Radarr and start automatic searches."""
    client = radarr.client_from_settings(session)
    if client is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Radarr is not configured in Settings")

    profile_id_str = get_setting(session, radarr.QUALITY_PROFILE_SETTING)
    profile_id = int(profile_id_str) if profile_id_str and profile_id_str.isdigit() else None
    try:
        if profile_id is None:
            profiles = client.quality_profiles()
            if not profiles:
                raise radarr.RadarrError("No quality profiles found in Radarr")
            profile_id = profiles[0]["id"]
        default_root_folder = get_setting(session, radarr.ROOT_FOLDER_SETTING)
        if not default_root_folder:
            root_folders = client.root_folders()
            if not root_folders:
                raise radarr.RadarrError("No root folders found in Radarr")
            default_root_folder = root_folders[0]["path"]
    except radarr.RadarrError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"Radarr error: {error}") from error

    min_avail = (
        get_setting(session, radarr.MIN_AVAILABILITY_SETTING) or radarr.DEFAULT_MIN_AVAILABILITY
    )

    queued_count = 0
    errors: list[str] = []
    for tmdb_id in dict.fromkeys(body.tmdb_ids):
        try:
            title = load_title(session, request, tmdb_id)
            radarr.queue_movie(
                session=session,
                tmdb_id=tmdb_id,
                title=title.title,
                year=title.year,
                language=title.original_language,
                client=client,
                profile_id=profile_id,
                default_root_folder=default_root_folder,
                min_avail=min_avail,
                search=True,
            )
            queued_count += 1
        except HTTPException as err:
            errors.append(f"TMDb {tmdb_id}: {err.detail}")
        except radarr.RadarrError as err:
            errors.append(f"TMDb {tmdb_id}: {err}")

    return BatchRadarrResponse(
        queued_count=queued_count,
        failed_count=len(errors),
        errors=errors,
    )


@router.post("/titles/{tmdb_id}/radarr")
def download_via_radarr(
    tmdb_id: int, user: AdultUser, session: DbSession, request: Request, tmdb: Tmdb
) -> RadarrMovieStatus:
    """Queue a movie for download via Radarr and start an automatic search."""
    title = load_title(session, request, tmdb_id)
    try:
        radarr.queue_movie(
            session=session,
            tmdb_id=tmdb_id,
            title=title.title,
            year=title.year,
            language=title.original_language,
            search=True,
        )
    except radarr.RadarrError as error:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"Radarr error: {error}") from error

    return RadarrMovieStatus(**radarr.movie_status(session, tmdb_id))
