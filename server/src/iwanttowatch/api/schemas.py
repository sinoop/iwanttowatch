from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from iwanttowatch.children import normalize_family_watchability
from iwanttowatch.models import Title
from iwanttowatch.reception import normalize_audience_reception

LanguageCode = Annotated[str, Field(pattern=r"^[a-z]{2,3}$")]


class Me(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    display_name: str
    is_admin: bool
    region: str
    languages: list[str]
    # TMDb provider IDs of the streaming services the user subscribes to.
    subscriptions: list[int]
    # Whether to show Rent and Buy options in film details.
    show_rent_buy: bool = False
    # Whether to show "Continue Watching on Jellyfin" on Discover.
    show_continue_watching: bool = False
    birth_year: int | None
    is_child: bool = False
    # Maximum film certificate in the user's region, e.g. "U/A 7+" or "PG".
    max_certificate: str | None = None
    # Default content type in Discovery: "movies", "standup", "concerts", "all".
    default_content_type: str = "movies"
    # Lookback window in days for the "Recently Added to Streaming" filter (1–30).
    recently_added_days: int = 7


# Optional; films from before it count a little against the user's matches.
BirthYear = Annotated[int, Field(ge=1900, le=2100)]


class ProfileUpdate(BaseModel):
    birth_year: BirthYear | None = None
    default_content_type: str | None = None
    show_continue_watching: bool | None = None
    recently_added_days: Annotated[int, Field(ge=1, le=30)] | None = None
    languages: list[LanguageCode] | None = Field(default=None, max_length=20)


class SetupStatus(BaseModel):
    complete: bool
    # Whether people can sign in with their Jellyfin username and password.
    jellyfin_login: bool


class NewAccount(BaseModel):
    username: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    display_name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=256)


class SetupRequest(NewAccount):
    # ISO 3166-1 alpha-2 country, used for streaming availability.
    region: str = Field(pattern=r"^[A-Z]{2}$")
    # ISO 639-1 codes of languages the user watches, e.g. ["ml", "en"].
    languages: list[LanguageCode] = Field(default_factory=list, max_length=20)


class LoginRequest(BaseModel):
    username: str
    password: str


class ImdbScore(BaseModel):
    """IMDb's rating of a film, shown when an admin turned IMDb ratings on."""

    # For linking to the film's IMDb page.
    id: str
    rating: float
    votes: int


def imdb_score(title: Title) -> ImdbScore | None:
    if title.imdb_id is None or title.imdb_rating is None or not title.imdb_votes:
        return None
    return ImdbScore(id=title.imdb_id, rating=title.imdb_rating, votes=title.imdb_votes)


class ClashHypothesis(BaseModel):
    id: str
    question: str
    kind: str
    tag_id: str | None = None
    feature_key: str | None = None
    answer: bool | None = None
    effect: str | None = None


def clash_hypotheses_out(raw: list[dict[str, Any]] | None) -> list[ClashHypothesis]:
    if not raw:
        return []
    return [ClashHypothesis.model_validate(item) for item in raw]


WatchabilityLevel = Literal["none", "mild", "moderate", "severe", "unknown"]


class ContentAdvisoryItem(BaseModel):
    level: WatchabilityLevel
    note: str = ""


class FamilyWatchability(BaseModel):
    score: int = Field(ge=1, le=10)
    recommended_age: str | None = None
    summary: str
    sex_nudity: ContentAdvisoryItem
    violence_gore: ContentAdvisoryItem
    profanity: ContentAdvisoryItem
    substances: ContentAdvisoryItem
    frightening: ContentAdvisoryItem


def family_watchability_out(raw: dict[str, Any] | None) -> FamilyWatchability | None:
    normalized = normalize_family_watchability(raw)
    if normalized is None:
        return None
    return FamilyWatchability.model_validate(normalized)


ReceptionConsensus = Literal[
    "acclaimed",
    "positive",
    "mixed",
    "divisive",
    "negative",
    "insufficient",
]


class AudienceReception(BaseModel):
    consensus: ReceptionConsensus
    summary: str
    praised: list[str] = Field(default_factory=list)
    criticisms: list[str] = Field(default_factory=list)
    best_for: str = ""
    review_count: int = 0
    web_grounded: bool = False


def audience_reception_out(raw: dict[str, Any] | None) -> AudienceReception | None:
    normalized = normalize_audience_reception(raw)
    if normalized is None:
        return None
    return AudienceReception.model_validate(normalized)


class TmdbReview(BaseModel):
    id: str
    author: str
    rating: float | None = None
    content: str
    created_at: str | None = None
    url: str | None = None


class TmdbReviewsOut(BaseModel):
    reviews: list[TmdbReview] = Field(default_factory=list)
