import logging
import threading
import traceback
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import text
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.sessions import SessionMiddleware

from iwanttowatch import __version__
from iwanttowatch.api import (
    auth,
    backup,
    backups,
    children,
    declutter,
    feed,
    imports,
    integrations,
    invites,
    jellyfin,
    library,
    mcp,
    people,
    radar,
    reactions,
    streaming,
    together,
    vote,
)
from iwanttowatch.api import settings as settings_api
from iwanttowatch.backups import BackupWorker, back_up
from iwanttowatch.config import Settings
from iwanttowatch.db import create_db_engine, upgrade_database, upgrade_pending
from iwanttowatch.feed import FeedWorker
from iwanttowatch.imports import ImportWorker
from iwanttowatch.jellyfin import JellyfinWorker
from iwanttowatch.updates import UpdateChecker

SESSION_MAX_AGE = 30 * 24 * 3600
IMMUTABLE = "public, max-age=31536000, immutable"
MAX_LOG_ENTRIES = 500
_IGNORED_ACCESS_PATHS = ("/healthz", "/api/v1/settings/logs")


@dataclass(frozen=True)
class LogEntry:
    id: int
    timestamp: datetime
    level: str
    logger: str
    message: str


class RingBufferLogHandler(logging.Handler):
    """Thread-safe in-memory ring buffer capturing recent server log records."""

    def __init__(self, maxlen: int = MAX_LOG_ENTRIES) -> None:
        super().__init__(level=logging.INFO)
        self._entries: deque[LogEntry] = deque(maxlen=maxlen)
        self._lock = threading.Lock()
        self._next_id = 1

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = record.getMessage()
            if record.name == "uvicorn.access" and any(p in msg for p in _IGNORED_ACCESS_PATHS):
                return
            if record.exc_info:
                if not record.exc_text:
                    record.exc_text = "".join(traceback.format_exception(*record.exc_info)).rstrip()
                if record.exc_text:
                    msg = f"{msg}\n{record.exc_text}"
            ts = datetime.fromtimestamp(record.created, tz=UTC)
            with self._lock:
                entry = LogEntry(
                    id=self._next_id,
                    timestamp=ts,
                    level=record.levelname,
                    logger=record.name,
                    message=msg,
                )
                self._next_id += 1
                self._entries.append(entry)
        except Exception:
            self.handleError(record)

    def entries(
        self,
        *,
        min_level: int = logging.INFO,
        search: str | None = None,
        limit: int = 200,
    ) -> tuple[int, list[LogEntry]]:
        needle = search.strip().lower() if search else ""
        with self._lock:
            snapshot = list(self._entries)
        matched = [
            e
            for e in reversed(snapshot)
            if getattr(logging, e.level, logging.INFO) >= min_level
            and (not needle or needle in e.message.lower() or needle in e.logger.lower())
        ]
        return len(matched), matched[:limit]

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


log_buffer = RingBufferLogHandler()


def install_log_buffer() -> None:
    """Attach the in-memory ring buffer handler to application and uvicorn loggers."""
    pkg_log = logging.getLogger("iwanttowatch")
    if pkg_log.level == logging.NOTSET or pkg_log.level > logging.INFO:
        pkg_log.setLevel(logging.INFO)
    for name in ("iwanttowatch", "uvicorn.error", "uvicorn.access"):
        target = logging.getLogger(name)
        if log_buffer not in target.handlers:
            target.addHandler(log_buffer)


def ensure_debug_logging() -> None:
    """Ensure iwanttowatch.* INFO logs (like profiling) are emitted."""
    install_log_buffer()
    pkg_log = logging.getLogger("iwanttowatch")
    pkg_log.setLevel(logging.INFO)
    if (
        not any(type(h) is logging.StreamHandler for h in pkg_log.handlers)
        and not logging.getLogger().handlers
    ):
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))
        pkg_log.addHandler(handler)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    install_log_buffer()
    if settings.debug:
        ensure_debug_logging()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    engine = create_db_engine(settings.database_url)
    backup_dir = settings.backup_dir or settings.data_dir / "backups"
    # A copy from before the upgrade, in case a migration goes wrong.
    if upgrade_pending(engine):
        back_up(engine, backup_dir, before_upgrade=True)
    upgrade_database(engine)

    app = FastAPI(title="iWantToWatch", version=__version__)
    app.state.engine = engine
    app.state.tmdb_base_url = settings.tmdb_base_url
    app.state.data_dir = settings.data_dir
    app.state.debug = settings.debug
    app.state.feed_worker = FeedWorker(engine, settings.tmdb_base_url, settings.data_dir)
    app.state.feed_worker.start()
    # A finished import changes the user's taste, so their feed is rebuilt.
    app.state.import_worker = ImportWorker(
        engine, settings.tmdb_base_url, on_done=app.state.feed_worker.request
    )
    app.state.import_worker.start()
    app.state.jellyfin_worker = JellyfinWorker(engine, settings.tmdb_base_url)
    app.state.jellyfin_worker.start()
    app.state.backup_dir = backup_dir
    app.state.update_checker = UpdateChecker(settings.update_check_url)
    BackupWorker(engine, backup_dir).start()
    # Text compresses well: the web app's script is about a third of its size gzipped.
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.resolve_secret_key(),
        session_cookie="iwanttowatch_session",
        max_age=SESSION_MAX_AGE,
        same_site="lax",
    )
    modules = (
        auth, settings_api, imports, library, reactions, jellyfin, streaming, feed, backup,
        backups, together, children, vote, invites, mcp, declutter, radar, people, integrations,
    )  # fmt: skip
    for module in modules:
        app.include_router(module.router)

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok"}

    if settings.static_dir is not None:
        _serve_web_app(app, settings.static_dir.resolve())
    return app


def _serve_web_app(app: FastAPI, static_dir: Path) -> None:
    """Serve the built single-page app; unknown non-API paths get index.html."""
    index = static_dir / "index.html"

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str) -> FileResponse:
        # MCP clients look under .well-known for OAuth; they must get a 404, not the app.
        if path == "api" or path.startswith(("api/", ".well-known/")):
            raise HTTPException(404)
        file = (static_dir / path).resolve()
        if path and file.is_file() and file.is_relative_to(static_dir):
            # Built assets have a content hash in their name, so they never change.
            if path.startswith("assets/"):
                return FileResponse(file, headers={"Cache-Control": IMMUTABLE})
            return FileResponse(file)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
