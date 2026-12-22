import logging
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from iwanttowatch import __version__, imdb, radarr
from iwanttowatch.api import integrations, mcp
from iwanttowatch.api.deps import AdminUser, CurrentUser, DbSession
from iwanttowatch.backups import (
    DB_COMPACT_DAYS_SETTING,
    DB_COMPACT_ENABLED_SETTING,
    DB_COMPACT_LAST_AT_SETTING,
    DEFAULT_COMPACT_DAYS,
    compact_database,
    db_size_bytes,
)
from iwanttowatch.db import utcnow
from iwanttowatch.jellyfin import API_KEY_SETTING as JELLYFIN_KEY_SETTING
from iwanttowatch.jellyfin import (
    STATUS_KEY,
    URL_SETTING,
    WEBHOOK_TOKEN_SETTING,
    JellyfinAuthError,
    JellyfinClient,
    JellyfinError,
)
from iwanttowatch.llm import (
    CLAUDE_KEY_SETTING,
    DEFAULT_CLAUDE_MODEL,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_OPENAI_MODEL,
    DEFAULT_OPENAI_URL,
    DISABLED_PURPOSES_SETTING,
    GEMINI_KEY_SETTING,
    MODEL_SETTING_FOR,
    OLLAMA_SEARXNG_URL_SETTING,
    OLLAMA_URL_SETTING,
    OLLAMA_WEB_SEARCH_KEY_SETTING,
    OPENAI_KEY_SETTING,
    OPENAI_URL_SETTING,
    ORDER_SETTING,
    TOGGLEABLE_PURPOSES,
    LlmError,
    ProviderName,
    ToggleablePurpose,
    clean_api_key,
    clean_openai_base_url,
    default_openai_model_for,
    disabled_purposes,
    llm_order,
    make_provider,
    models_for,
    purpose_models,
    set_models_for,
    set_purpose_models,
)
from iwanttowatch.models import (
    ConnectorStatus,
    LibraryItem,
    LlmCall,
    Title,
    User,
    get_setting,
    set_setting,
)
from iwanttowatch.tmdb import API_KEY_SETTING, TmdbAuthError, TmdbClient, TmdbError
from iwanttowatch.updates import (
    UpdateChecker,
    is_update_check_enabled,
    set_update_check_enabled,
)

router = APIRouter(prefix="/api/v1/settings")


class PurposeModel(BaseModel):
    provider: ProviderName
    model: str = Field(min_length=1, max_length=200)


class LlmSettings(BaseModel):
    # The providers in use, asked in this order until one answers; empty means off.
    order: list[ProviderName]
    ollama_url: str | None
    ollama_model: str | None
    ollama_models: list[str] = Field(default_factory=list)
    ollama_web_search_configured: bool = False
    ollama_searxng_url: str | None = None
    gemini_configured: bool
    gemini_model: str | None
    gemini_models: list[str] = Field(default_factory=list)
    default_gemini_model: str = DEFAULT_GEMINI_MODEL
    openai_base_url: str | None = None
    openai_configured: bool = False
    openai_model: str | None = None
    openai_models: list[str] = Field(default_factory=list)
    default_openai_url: str = DEFAULT_OPENAI_URL
    default_openai_model: str = DEFAULT_OPENAI_MODEL
    claude_configured: bool = False
    claude_model: str | None = None
    claude_models: list[str] = Field(default_factory=list)
    default_claude_model: str = DEFAULT_CLAUDE_MODEL
    # AI call purposes manually turned off by an admin.
    disabled_purposes: list[ToggleablePurpose] = Field(default_factory=list)
    # Optional per-purpose (provider, model) overrides.
    purpose_models: dict[ToggleablePurpose, PurposeModel] = Field(default_factory=dict)


class JellyfinSettings(BaseModel):
    url: str | None
    linked_users: int
    library_movies: int
    # Items that couldn't be matched to a TMDb movie, as "Name (year)"; at most 20.
    unmatched: list[str]
    unmatched_count: int
    synced_at: datetime | None
    error: str | None
    webhook_at: datetime | None
    # Path and query of the webhook URL, including its secret token; admins only.
    webhook_path: str | None


class ImdbSettings(BaseModel):
    enabled: bool
    # When IMDb's ratings file was last downloaded, and why the last download failed.
    updated_at: datetime | None
    error: str | None
    # Films in the catalogue that have an IMDb rating.
    rated_films: int


class RadarrProfile(BaseModel):
    id: int
    name: str


class RadarrRootFolder(BaseModel):
    id: int
    path: str
    free_space: int | None = None


class RadarrSettings(BaseModel):
    configured: bool
    url: str | None = None
    quality_profile_id: int | None = None
    root_folder_path: str | None = None
    minimum_availability: str = radarr.DEFAULT_MIN_AVAILABILITY
    auto_sync_shortlist: bool = False
    profiles: list[RadarrProfile] = Field(default_factory=list)
    root_folders: list[RadarrRootFolder] = Field(default_factory=list)
    language_root_folders: dict[str, str] = Field(default_factory=dict)
    error: str | None = None


class ServerSettings(BaseModel):
    # The running release, from the package metadata (pyproject.toml).
    version: str
    # Whether the server checks GitHub Releases for newer versions.
    update_check_enabled: bool = True
    # Latest GitHub release version when fetched (without a leading 'v').
    latest_version: str | None = None
    # URL to the latest GitHub release page.
    latest_release_url: str | None = None
    # True when `update_check_enabled` is on and `latest_version` is newer than `version`.
    update_available: bool = False
    # UTC timestamp of the most recent update check attempt.
    update_checked_at: datetime | None = None
    tmdb_configured: bool
    # Whether an admin created a key for the read-only debugging MCP server at /mcp.
    mcp_enabled: bool
    # Whether an admin created a key for the Home Assistant integration.
    home_assistant_enabled: bool = False
    # Whether per-request timing logs are enabled for movie popup profiling.
    profiling_enabled: bool = False
    # Automatically run AI movie analysis when opening a film popup if missing.
    ai_auto_analyze: bool = False
    # Automatic daily orphan-pruning and SQLite VACUUM.
    db_compact_enabled: bool = False
    db_compact_days: int = DEFAULT_COMPACT_DAYS
    db_compact_last_at: datetime | None = None
    db_size_bytes: int = 0
    llm: LlmSettings
    jellyfin: JellyfinSettings
    imdb: ImdbSettings
    radarr: RadarrSettings


class RadarrUpdate(BaseModel):
    url: str = Field(min_length=1, max_length=500)
    api_key: str | None = Field(default=None, max_length=200)
    quality_profile_id: int | None = None
    root_folder_path: str | None = None
    minimum_availability: str = radarr.DEFAULT_MIN_AVAILABILITY
    language_root_folders: dict[str, str] = Field(default_factory=dict)
    auto_sync_shortlist: bool = False


class ImdbUpdate(BaseModel):
    enabled: bool


class LlmCallOut(BaseModel):
    id: int
    created_at: datetime
    purpose: str
    provider: str
    model: str
    # Whose taste the call was about, for suggestions and personas.
    user: str | None
    system: str
    prompt: str
    reply: str | None
    error: str | None
    duration_ms: int


class LlmActivity(BaseModel):
    total: int
    page: int
    total_pages: int
    last_hour: int
    last_day: int
    failed_last_day: int
    # Newest first.
    calls: list[LlmCallOut]


class TmdbKey(BaseModel):
    # A v3 API key or a v4 API Read Access Token from themoviedb.org/settings/api.
    api_key: str = Field(min_length=16, max_length=1024)


class JellyfinUpdate(BaseModel):
    url: str = Field(min_length=1, max_length=500)
    # An API key from Jellyfin's Dashboard → API Keys. Omit to keep the stored key.
    api_key: str | None = Field(default=None, max_length=200)


class LlmOrder(BaseModel):
    order: list[ProviderName]


class LlmUpdate(BaseModel):
    provider: ProviderName
    model: str | None = Field(default=None, max_length=200)
    # Whether this model should become the provider's default model (used in the fallback order).
    set_as_default: bool = True
    ollama_url: str | None = Field(default=None, max_length=500)
    ollama_web_search_api_key: str | None = Field(default=None, max_length=500)
    clear_ollama_web_search_api_key: bool = False
    ollama_searxng_url: str | None = Field(default=None, max_length=500)
    # Omit to keep the stored key.
    gemini_api_key: str | None = Field(default=None, max_length=500)
    openai_base_url: str | None = Field(default=None, max_length=500)
    openai_api_key: str | None = Field(default=None, max_length=500)
    claude_api_key: str | None = Field(default=None, max_length=500)


class LlmDefaultModel(BaseModel):
    model: str = Field(min_length=1, max_length=200)


def _utc(value: datetime | None) -> datetime | None:
    # SQLite returns stored UTC times without their time zone.
    return value.replace(tzinfo=UTC) if value else None


def _jellyfin_out(session: Session, is_admin: bool) -> JellyfinSettings:
    url = get_setting(session, URL_SETTING)
    sync = session.get(ConnectorStatus, STATUS_KEY)
    token = get_setting(session, WEBHOOK_TOKEN_SETTING)
    unmatched = (
        select(LibraryItem.name, LibraryItem.year)
        .where(LibraryItem.tmdb_id.is_(None))
        .distinct()
        .subquery()
    )
    return JellyfinSettings(
        url=url,
        linked_users=session.scalar(select(func.count()).where(User.jellyfin_user_id.is_not(None)))
        or 0,
        library_movies=session.scalar(select(func.count(LibraryItem.item_id.distinct()))) or 0,
        unmatched=[
            f"{name} ({year})" if year and str(year) not in name else name
            for name, year in session.execute(
                select(unmatched).order_by(unmatched.c.name).limit(20)
            )
        ],
        unmatched_count=session.scalar(select(func.count()).select_from(unmatched)) or 0,
        synced_at=_utc(sync.synced_at) if sync else None,
        error=sync.error if sync else None,
        webhook_at=_utc(sync.webhook_at) if sync else None,
        webhook_path=f"/api/v1/webhooks/jellyfin?token={token}" if is_admin and token else None,
    )


def _imdb_out(session: Session) -> ImdbSettings:
    state = session.get(ConnectorStatus, imdb.STATUS_KEY)
    return ImdbSettings(
        enabled=imdb.enabled(session),
        updated_at=_utc(state.synced_at) if state else None,
        error=state.error if state else None,
        rated_films=session.scalar(select(func.count()).where(Title.imdb_votes.is_not(None))) or 0,
    )


def _radarr_out(session: Session, is_admin: bool) -> RadarrSettings:
    url = get_setting(session, radarr.URL_SETTING)
    if not url:
        return RadarrSettings(configured=False, url=None)
    profile_id_str = get_setting(session, radarr.QUALITY_PROFILE_SETTING)
    profile_id = int(profile_id_str) if profile_id_str and profile_id_str.isdigit() else None
    root_folder = get_setting(session, radarr.ROOT_FOLDER_SETTING)
    min_avail = (
        get_setting(session, radarr.MIN_AVAILABILITY_SETTING) or radarr.DEFAULT_MIN_AVAILABILITY
    )

    profiles: list[RadarrProfile] = []
    root_folders: list[RadarrRootFolder] = []
    error: str | None = None

    if is_admin:
        client = radarr.client_from_settings(session)
        if client:
            try:
                raw_profiles = client.quality_profiles()
                profiles = [
                    RadarrProfile(id=p["id"], name=p["name"])
                    for p in raw_profiles
                    if "id" in p and "name" in p
                ]
                raw_folders = client.root_folders()
                root_folders = [
                    RadarrRootFolder(
                        id=f.get("id", idx), path=f["path"], free_space=f.get("freeSpace")
                    )
                    for idx, f in enumerate(raw_folders, 1)
                    if "path" in f
                ]
            except radarr.RadarrError as err:
                error = str(err)

    return RadarrSettings(
        configured=True,
        url=url,
        quality_profile_id=profile_id,
        root_folder_path=root_folder,
        minimum_availability=min_avail,
        auto_sync_shortlist=radarr.is_auto_sync_enabled(session),
        profiles=profiles,
        root_folders=root_folders,
        language_root_folders=radarr.get_language_root_folders(session),
        error=error,
    )


DEBUG_PROFILING_SETTING = "debug_profiling"
AI_AUTO_ANALYZE_SETTING = "ai_auto_analyze"


def _settings_out(
    session: Session,
    is_admin: bool,
    update_checker: UpdateChecker | None = None,
) -> ServerSettings:
    # Secrets are never returned, only whether they are set.
    raw_days = get_setting(session, DB_COMPACT_DAYS_SETTING)
    compact_days = int(raw_days) if raw_days and raw_days.isdigit() else DEFAULT_COMPACT_DAYS
    raw_last = get_setting(session, DB_COMPACT_LAST_AT_SETTING)
    last_at = datetime.fromisoformat(raw_last) if raw_last else None
    bind = session.get_bind()
    size = db_size_bytes(bind) if isinstance(bind, Engine) else 0
    update_enabled = is_update_check_enabled(session)
    if update_checker is not None:
        update_status = update_checker.get_status(enabled=update_enabled)
        latest_version = update_status.latest_version
        latest_release_url = update_status.latest_release_url
        update_available = update_status.update_available
        update_checked_at = update_status.checked_at
    else:
        latest_version = None
        latest_release_url = None
        update_available = False
        update_checked_at = None
    return ServerSettings(
        version=__version__,
        update_check_enabled=update_enabled,
        latest_version=latest_version,
        latest_release_url=latest_release_url,
        update_available=update_available,
        update_checked_at=update_checked_at,
        tmdb_configured=get_setting(session, API_KEY_SETTING) is not None,
        mcp_enabled=get_setting(session, mcp.KEY_SETTING) is not None,
        home_assistant_enabled=get_setting(session, integrations.KEY_SETTING) is not None,
        profiling_enabled=get_setting(session, DEBUG_PROFILING_SETTING) == "on",
        ai_auto_analyze=get_setting(session, AI_AUTO_ANALYZE_SETTING) == "on",
        db_compact_enabled=get_setting(session, DB_COMPACT_ENABLED_SETTING) == "on",
        db_compact_days=compact_days,
        db_compact_last_at=last_at,
        db_size_bytes=size,
        jellyfin=_jellyfin_out(session, is_admin),
        imdb=_imdb_out(session),
        radarr=_radarr_out(session, is_admin),
        llm=LlmSettings(
            order=llm_order(session),
            ollama_url=get_setting(session, OLLAMA_URL_SETTING),
            ollama_model=get_setting(session, MODEL_SETTING_FOR["ollama"]),
            ollama_models=models_for(session, "ollama"),
            ollama_web_search_configured=get_setting(session, OLLAMA_WEB_SEARCH_KEY_SETTING)
            is not None,
            ollama_searxng_url=get_setting(session, OLLAMA_SEARXNG_URL_SETTING),
            gemini_configured=get_setting(session, GEMINI_KEY_SETTING) is not None,
            gemini_model=get_setting(session, MODEL_SETTING_FOR["gemini"]),
            gemini_models=models_for(session, "gemini"),
            openai_base_url=get_setting(session, OPENAI_URL_SETTING),
            openai_configured=get_setting(session, OPENAI_KEY_SETTING) is not None,
            openai_model=get_setting(session, MODEL_SETTING_FOR["openai"]),
            openai_models=models_for(session, "openai"),
            claude_configured=get_setting(session, CLAUDE_KEY_SETTING) is not None,
            claude_model=get_setting(session, MODEL_SETTING_FOR["claude"]),
            claude_models=models_for(session, "claude"),
            disabled_purposes=disabled_purposes(session),
            purpose_models={
                purpose: PurposeModel(provider=prov, model=mod)
                for purpose, (prov, mod) in purpose_models(session).items()
            },
        ),
    )


@router.get("")
def read_settings(user: CurrentUser, request: Request, session: DbSession) -> ServerSettings:
    return _settings_out(session, user.is_admin, request.app.state.update_checker)


@router.put("/tmdb")
def set_tmdb_key(
    body: TmdbKey, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    api_key = body.api_key.strip()
    client = TmdbClient(api_key, request.app.state.engine, request.app.state.tmdb_base_url)
    try:
        client.get("/configuration")
    except TmdbAuthError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "TMDb rejected this key") from error
    except TmdbError as error:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, "Couldn't reach TMDb to check the key; try again"
        ) from error
    set_setting(session, API_KEY_SETTING, api_key)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.put("/jellyfin")
def set_jellyfin(
    body: JellyfinUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Connect a Jellyfin server; the API key is checked first, then a full sync starts."""
    url = body.url.strip().rstrip("/")
    api_key = (body.api_key or "").strip() or get_setting(session, JELLYFIN_KEY_SETTING)
    if not api_key:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a Jellyfin API key")
    try:
        JellyfinClient(url, api_key).server_name()
    except JellyfinAuthError as error:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Jellyfin rejected this API key"
        ) from error
    except JellyfinError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(error)) from error
    set_setting(session, URL_SETTING, url)
    set_setting(session, JELLYFIN_KEY_SETTING, api_key)
    if get_setting(session, WEBHOOK_TOKEN_SETTING) is None:
        set_setting(session, WEBHOOK_TOKEN_SETTING, secrets.token_urlsafe(24))
    session.commit()
    request.app.state.jellyfin_worker.request_full_sync()
    return _settings_out(session, True, request.app.state.update_checker)


@router.delete("/jellyfin")
def disconnect_jellyfin(_admin: AdminUser, request: Request, session: DbSession) -> ServerSettings:
    """Stop syncing. Watch history already synced stays; the library listing goes."""
    for key in (URL_SETTING, JELLYFIN_KEY_SETTING, WEBHOOK_TOKEN_SETTING):
        set_setting(session, key, None)
    session.execute(delete(LibraryItem))
    session.execute(delete(ConnectorStatus).where(ConnectorStatus.connector == STATUS_KEY))
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.post("/jellyfin/sync", status_code=status.HTTP_202_ACCEPTED)
def sync_jellyfin(_admin: AdminUser, request: Request) -> None:
    request.app.state.jellyfin_worker.request_full_sync()


@router.put("/radarr")
def set_radarr(
    body: RadarrUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Connect a Radarr server; verifies credentials and discovers profiles and folders."""
    url = body.url.strip().rstrip("/")
    api_key = (body.api_key or "").strip() or get_setting(session, radarr.API_KEY_SETTING)
    if not api_key:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "An API key is required to connect to Radarr"
        )
    client = radarr.RadarrClient(url, api_key)
    try:
        client.system_status()
        profiles = client.quality_profiles()
        root_folders = client.root_folders()
    except radarr.RadarrAuthError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Radarr rejected this API key") from error
    except radarr.RadarrError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(error)) from error

    profile_id = body.quality_profile_id
    if profile_id is None and profiles:
        profile_id = profiles[0].get("id")

    root_folder = body.root_folder_path
    if root_folder is None and root_folders:
        root_folder = root_folders[0].get("path")

    radarr.save_settings(
        session,
        url=url,
        api_key=api_key,
        quality_profile_id=profile_id,
        root_folder_path=root_folder,
        minimum_availability=body.minimum_availability,
        language_root_folders=body.language_root_folders,
        auto_sync_shortlist=body.auto_sync_shortlist,
    )
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.delete("/radarr")
def disconnect_radarr(_admin: AdminUser, request: Request, session: DbSession) -> ServerSettings:
    """Disconnect and clear Radarr configuration."""
    radarr.clear_settings(session)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


def _set_order(session: Session, order: list[ProviderName]) -> None:
    set_setting(session, ORDER_SETTING, ",".join(order) or None)


@router.put("/llm/order")
def order_llms(
    body: LlmOrder, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Which provider is asked first; the next answers when it fails."""
    if sorted(body.order) != sorted(llm_order(session)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "List each provider in use once")
    _set_order(session, body.order)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.put("/llm/{provider}/default-model")
def set_llm_default_model(
    provider: ProviderName,
    body: LlmDefaultModel,
    _admin: AdminUser,
    request: Request,
    session: DbSession,
) -> ServerSettings:
    """Choose which saved model is this provider's default in the fallback order."""
    model = body.model.strip()
    saved = models_for(session, provider)
    if model not in saved:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"Model '{model}' is not saved for {provider}"
        )
    set_setting(session, MODEL_SETTING_FOR[provider], model)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.delete("/llm/{provider}/models")
def remove_llm_model(
    provider: ProviderName,
    _admin: AdminUser,
    request: Request,
    session: DbSession,
    model: str = Query(min_length=1, max_length=200),
) -> ServerSettings:
    """Remove a saved model from a provider and clear any per-feature overrides using it."""
    target = model.strip()
    saved = models_for(session, provider)
    if target not in saved:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"Model '{target}' is not saved for {provider}"
        )
    if len(saved) <= 1 and provider in llm_order(session):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Cannot remove the last model while this provider is in use; "
            "turn the provider off instead",
        )
    remaining = [m for m in saved if m != target]
    set_models_for(session, provider, remaining)
    if get_setting(session, MODEL_SETTING_FOR[provider]) == target:
        set_setting(session, MODEL_SETTING_FOR[provider], remaining[0] if remaining else None)
    current_overrides = purpose_models(session)
    cleaned_overrides = {
        purpose: entry
        for purpose, entry in current_overrides.items()
        if entry != (provider, target)
    }
    if len(cleaned_overrides) != len(current_overrides):
        set_purpose_models(session, cleaned_overrides)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.delete("/llm/{provider}")
def remove_llm(
    provider: ProviderName, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Stop using a provider; its settings stay for turning it back on."""
    _set_order(session, [name for name in llm_order(session) if name != provider])
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.put("/llm")
def set_llm(
    body: LlmUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Set up an LLM provider after a short test prompt. A new provider is asked after
    the ones already in use."""
    gemini_key = clean_api_key(body.gemini_api_key) or clean_api_key(
        get_setting(session, GEMINI_KEY_SETTING)
    )
    stored_openai_url = (
        clean_openai_base_url(get_setting(session, OPENAI_URL_SETTING)) or DEFAULT_OPENAI_URL
    )
    openai_url = clean_openai_base_url(body.openai_base_url) or stored_openai_url
    provided_openai_key = clean_api_key(body.openai_api_key)
    openai_key = provided_openai_key or (
        clean_api_key(get_setting(session, OPENAI_KEY_SETTING))
        if openai_url == stored_openai_url
        else ""
    )
    claude_key = clean_api_key(body.claude_api_key) or clean_api_key(
        get_setting(session, CLAUDE_KEY_SETTING)
    )
    ollama_url = (body.ollama_url or "").strip() or None
    default_model = {
        "gemini": DEFAULT_GEMINI_MODEL,
        "openai": default_openai_model_for(openai_url),
        "claude": DEFAULT_CLAUDE_MODEL,
        "ollama": "",
    }[body.provider]
    model = (body.model or "").strip() or default_model
    if body.provider == "ollama" and not (ollama_url and model):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter the Ollama URL and a model name")
    if body.provider == "gemini" and not gemini_key:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter a Gemini API key")
    if body.provider == "openai":
        lower_url = openai_url.lower()
        if "openrouter.ai" in lower_url:
            if not openai_key:
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    "Enter an OpenRouter API key (from openrouter.ai/settings/keys)",
                )
            if not openai_key.startswith("sk-or-"):
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    "OpenRouter API keys start with 'sk-or-' "
                    "(create one at openrouter.ai/settings/keys)",
                )
        elif any(h in lower_url for h in ("api.openai.com", "api.groq.com", "api.mistral.ai")):
            if not openai_key:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter an API key")
        elif not (openai_key or body.openai_base_url):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter an API key or custom base URL")
    if body.provider == "claude" and not claude_key:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enter an Anthropic API key")
    try:
        llm = make_provider(
            session,
            "test",
            body.provider,
            model,
            ollama_url,
            gemini_key,
            openai_url=openai_url,
            openai_api_key=openai_key,
            claude_api_key=claude_key,
        )
        if not llm.generate("Answer with one word.", "Say OK."):
            raise LlmError("The model returned an empty answer")
    except LlmError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Test failed: {error}") from error

    openai_url_changed = body.provider == "openai" and openai_url != stored_openai_url
    if body.provider == "ollama":
        set_setting(session, OLLAMA_URL_SETTING, ollama_url)
        if body.clear_ollama_web_search_api_key:
            set_setting(session, OLLAMA_WEB_SEARCH_KEY_SETTING, None)
        elif body.ollama_web_search_api_key and body.ollama_web_search_api_key.strip():
            set_setting(
                session, OLLAMA_WEB_SEARCH_KEY_SETTING, body.ollama_web_search_api_key.strip()
            )
        if body.ollama_searxng_url is not None:
            set_setting(
                session,
                OLLAMA_SEARXNG_URL_SETTING,
                body.ollama_searxng_url.strip().rstrip("/") or None,
            )
    elif body.provider == "gemini":
        set_setting(session, GEMINI_KEY_SETTING, gemini_key)
    elif body.provider == "openai":
        set_setting(session, OPENAI_URL_SETTING, openai_url)
        if openai_key:
            set_setting(session, OPENAI_KEY_SETTING, openai_key)
    else:
        set_setting(session, CLAUDE_KEY_SETTING, claude_key)

    existing_models = [] if openai_url_changed else models_for(session, body.provider)
    if model not in existing_models:
        existing_models.append(model)
    set_models_for(session, body.provider, existing_models)
    if (
        body.set_as_default
        or openai_url_changed
        or not get_setting(session, MODEL_SETTING_FOR[body.provider])
    ):
        set_setting(session, MODEL_SETTING_FOR[body.provider], model)
    if openai_url_changed:
        current_overrides = purpose_models(session)
        cleaned_overrides = {
            purpose: entry
            for purpose, entry in current_overrides.items()
            if entry[0] != "openai" or entry[1] in existing_models
        }
        if len(cleaned_overrides) != len(current_overrides):
            set_purpose_models(session, cleaned_overrides)

    order = llm_order(session)
    if body.provider not in order:
        _set_order(session, [*order, body.provider])
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.put("/imdb")
def set_imdb(
    body: ImdbUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Use IMDb's ratings for films' quality, under IMDb's non-commercial terms. Turning
    them on rebuilds every feed, which downloads them; turning them off removes them."""
    users = session.scalars(select(User.id)).all()
    worker = request.app.state.feed_worker
    if body.enabled:
        set_setting(session, imdb.SETTING, "on")
        session.commit()
        for user_id in users:
            worker.request(user_id)
    else:
        set_setting(session, imdb.SETTING, None)
        imdb.forget_ratings(session, request.app.state.data_dir)
        for user_id in users:
            worker.rescore_soon(user_id)
    return _settings_out(session, True, request.app.state.update_checker)


class UpdatesUpdate(BaseModel):
    enabled: bool


@router.put("/updates")
def set_updates(
    body: UpdatesUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Toggle periodic checks against GitHub Releases for newer versions."""
    set_update_check_enabled(session, body.enabled)
    session.commit()
    checker: UpdateChecker = request.app.state.update_checker
    if body.enabled:
        checker.check_now()
    return _settings_out(session, True, checker)


@router.post("/updates/check")
def check_updates(_admin: AdminUser, request: Request, session: DbSession) -> ServerSettings:
    """Force an immediate check against GitHub Releases when enabled."""
    checker: UpdateChecker = request.app.state.update_checker
    if is_update_check_enabled(session):
        checker.check_now()
    return _settings_out(session, True, checker)


class ProfilingUpdate(BaseModel):
    enabled: bool


@router.put("/profiling")
def set_profiling(
    body: ProfilingUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Toggle per-request timing logs for movie popup profiling."""
    from iwanttowatch.main import ensure_debug_logging

    if body.enabled:
        ensure_debug_logging()
        set_setting(session, DEBUG_PROFILING_SETTING, "on")
    else:
        set_setting(session, DEBUG_PROFILING_SETTING, None)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


class AutoAnalyzeUpdate(BaseModel):
    enabled: bool


@router.put("/llm/auto-analyze")
def set_ai_auto_analyze(
    body: AutoAnalyzeUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Toggle automatic AI movie analysis when opening a film popup."""
    set_setting(session, AI_AUTO_ANALYZE_SETTING, "on" if body.enabled else None)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


class LlmPurposesUpdate(BaseModel):
    disabled_purposes: list[ToggleablePurpose] | None = None
    purpose_models: dict[ToggleablePurpose, PurposeModel | None] | None = None


@router.put("/llm/purposes")
def set_llm_purposes(
    body: LlmPurposesUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Enable or disable individual AI call types and optionally choose a model per feature."""
    if body.disabled_purposes is not None:
        disabled_set = set(body.disabled_purposes)
        ordered = [purpose for purpose in TOGGLEABLE_PURPOSES if purpose in disabled_set]
        set_setting(session, DISABLED_PURPOSES_SETTING, ",".join(ordered) if ordered else None)
    if body.purpose_models is not None:
        cleaned: dict[ToggleablePurpose, tuple[ProviderName, str]] = {}
        for purpose, choice in body.purpose_models.items():
            if choice is None:
                continue
            model = choice.model.strip()
            if not model:
                continue
            if model not in models_for(session, choice.provider):
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    f"Model '{model}' is not saved for {choice.provider}",
                )
            cleaned[purpose] = (choice.provider, model)
        set_purpose_models(session, cleaned)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


class CompactionUpdate(BaseModel):
    enabled: bool | None = None
    retention_days: int | None = Field(default=None, ge=1, le=365)


class CompactionResultOut(BaseModel):
    titles_removed: int
    availability_removed: int
    cache_removed: int
    size_before: int
    size_after: int


@router.put("/compaction")
def set_compaction(
    body: CompactionUpdate, _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Configure daily automatic orphan-pruning and SQLite VACUUM."""
    if body.enabled is not None:
        set_setting(session, DB_COMPACT_ENABLED_SETTING, "on" if body.enabled else None)
    if body.retention_days is not None:
        set_setting(session, DB_COMPACT_DAYS_SETTING, str(body.retention_days))
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.post("/compaction/run")
def run_compaction(_admin: AdminUser, session: DbSession, request: Request) -> CompactionResultOut:
    """Prune unreferenced cached titles/availability/expired cache rows and VACUUM now."""
    raw_days = get_setting(session, DB_COMPACT_DAYS_SETTING)
    days = int(raw_days) if raw_days and raw_days.isdigit() else DEFAULT_COMPACT_DAYS
    result = compact_database(request.app.state.engine, days)
    return CompactionResultOut(
        titles_removed=result.titles_removed,
        availability_removed=result.availability_removed,
        cache_removed=result.cache_removed,
        size_before=result.size_before,
        size_after=result.size_after,
    )


class McpKey(BaseModel):
    # Shown once; only its hash is stored.
    key: str


@router.post("/mcp")
def create_mcp_key(_admin: AdminUser, session: DbSession) -> McpKey:
    """A key for the debugging MCP server, replacing any earlier one."""
    key = mcp.create_key(session)
    session.commit()
    return McpKey(key=key)


@router.delete("/mcp")
def remove_mcp_key(_admin: AdminUser, request: Request, session: DbSession) -> ServerSettings:
    """Turn the MCP server off by forgetting its key."""
    set_setting(session, mcp.KEY_SETTING, None)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


class HomeAssistantKey(BaseModel):
    # Shown once; only its hash is stored.
    key: str


@router.post("/home-assistant")
def create_home_assistant_key(_admin: AdminUser, session: DbSession) -> HomeAssistantKey:
    """A key for the Home Assistant integration, replacing any earlier one."""
    key = integrations.create_key(session)
    session.commit()
    return HomeAssistantKey(key=key)


@router.delete("/home-assistant")
def remove_home_assistant_key(
    _admin: AdminUser, request: Request, session: DbSession
) -> ServerSettings:
    """Disconnect Home Assistant by forgetting its key."""
    set_setting(session, integrations.KEY_SETTING, None)
    session.commit()
    return _settings_out(session, True, request.app.state.update_checker)


@router.get("/llm/calls")
def read_llm_calls(
    _admin: AdminUser,
    session: DbSession,
    page: int = Query(1, ge=1),
    limit: int = Query(10, ge=1, le=100),
) -> LlmActivity:
    """Recent calls to the LLM in the last 24 hours with their prompts and replies."""
    now = utcnow()
    since_day = now - timedelta(days=1)

    def count(since: timedelta, failed: bool = False) -> int:
        query = select(func.count()).where(LlmCall.created_at >= now - since)
        if failed:
            query = query.where(LlmCall.error.is_not(None))
        return session.scalar(query) or 0

    total = count(timedelta(days=1))
    total_pages = max(1, (total + limit - 1) // limit)
    page = min(page, total_pages) if total > 0 else 1
    offset = (page - 1) * limit

    rows = session.execute(
        select(LlmCall, User.display_name)
        .outerjoin(User, User.id == LlmCall.user_id)
        .where(LlmCall.created_at >= since_day)
        .order_by(LlmCall.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    return LlmActivity(
        total=total,
        page=page,
        total_pages=total_pages,
        last_hour=count(timedelta(hours=1)),
        last_day=total,
        failed_last_day=count(timedelta(days=1), failed=True),
        calls=[
            LlmCallOut(
                id=call.id,
                created_at=call.created_at.replace(tzinfo=UTC),
                purpose=call.purpose,
                provider=call.provider,
                model=call.model,
                user=name,
                system=call.system,
                prompt=call.prompt,
                reply=call.reply,
                error=call.error,
                duration_ms=call.duration_ms,
            )
            for call, name in rows
        ],
    )


LogLevelFilter = Literal["ALL", "INFO", "WARNING", "ERROR"]


class ServerLogEntryOut(BaseModel):
    id: int
    timestamp: datetime
    level: str
    logger: str
    message: str


class ServerLogsOut(BaseModel):
    total: int
    entries: list[ServerLogEntryOut]


@router.get("/logs")
def read_server_logs(
    _admin: AdminUser,
    level: LogLevelFilter = "ALL",
    search: str | None = Query(default=None, max_length=200),
    limit: int = Query(200, ge=1, le=500),
) -> ServerLogsOut:
    """Recent in-memory application and server logs for admin troubleshooting."""
    from iwanttowatch.main import log_buffer

    min_level = {
        "ALL": logging.DEBUG,
        "INFO": logging.INFO,
        "WARNING": logging.WARNING,
        "ERROR": logging.ERROR,
    }[level]
    total, entries = log_buffer.entries(min_level=min_level, search=search, limit=limit)
    return ServerLogsOut(
        total=total,
        entries=[
            ServerLogEntryOut(
                id=e.id,
                timestamp=e.timestamp,
                level=e.level,
                logger=e.logger,
                message=e.message,
            )
            for e in entries
        ],
    )


@router.delete("/logs")
def clear_server_logs(_admin: AdminUser) -> ServerLogsOut:
    """Clear the in-memory server log buffer."""
    from iwanttowatch.main import log_buffer

    log_buffer.clear()
    return ServerLogsOut(total=0, entries=[])
