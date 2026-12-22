"""Optional text generation through a local Ollama server or the Google Gemini API.

Nothing in iWantToWatch requires an LLM; features that use one are skipped when
none is configured. With both set up, the admin's order decides which is asked
first; the other answers when it fails, say at Gemini's daily limit or with Ollama
switched off. Every call is logged, with its prompt and reply, so an admin can
see in Settings how often it's called and what it was sent.
"""

import json
import logging
import re
import time
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Literal, Protocol
from urllib.parse import urlparse

import httpx
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from iwanttowatch.db import utcnow
from iwanttowatch.models import LlmCall, get_setting, set_setting

log = logging.getLogger(__name__)

# The providers in use, first choice first, comma-separated: "gemini,ollama".
ORDER_SETTING = "llm_order"
# Comma-separated AI call purposes manually turned off by an admin.
DISABLED_PURPOSES_SETTING = "llm_disabled_purposes"
# JSON object mapping ToggleablePurpose -> {"provider": ProviderName, "model": str}.
PURPOSE_MODELS_SETTING = "llm_purpose_models"
OLLAMA_URL_SETTING = "ollama_url"
OLLAMA_MODEL_SETTING = "ollama_model"
OLLAMA_MODELS_SETTING = "ollama_models"
OLLAMA_WEB_SEARCH_KEY_SETTING = "ollama_web_search_api_key"
OLLAMA_SEARXNG_URL_SETTING = "ollama_searxng_url"
GEMINI_KEY_SETTING = "gemini_api_key"
GEMINI_MODEL_SETTING = "gemini_model"
GEMINI_MODELS_SETTING = "gemini_models"
OPENAI_URL_SETTING = "openai_base_url"
OPENAI_KEY_SETTING = "openai_api_key"
OPENAI_MODEL_SETTING = "openai_model"
OPENAI_MODELS_SETTING = "openai_models"
# JSON array of OpenAI-compatible endpoints (id, name, base_url, api_key, model, models).
OPENAI_ENDPOINTS_SETTING = "openai_endpoints"
CLAUDE_KEY_SETTING = "claude_api_key"
CLAUDE_MODEL_SETTING = "claude_model"
CLAUDE_MODELS_SETTING = "claude_models"

OLLAMA_WEB_SEARCH_URL = "https://ollama.com/api/web_search"
SEARCH_TIMEOUT_SECONDS = 15
MAX_TOOL_ROUNDS = 3
MAX_SEARCH_RESULTS = 5

WEB_SEARCH_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": (
            "Search the web for current information about films, releases, cast, crew, "
            "reviews, or facts not present in the prompt."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "The search query string.",
                }
            },
            "required": ["query"],
        },
    },
}

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
# An alias Google moves to its current Flash model, so the default survives renames.
DEFAULT_GEMINI_MODEL = "gemini-flash-latest"
DEFAULT_OPENAI_URL = "https://api.openai.com/v1"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
DEFAULT_OPENROUTER_MODEL = "openrouter/free"
DEFAULT_OPENAI_MAX_TOKENS = 4096
CLAUDE_BASE_URL = "https://api.anthropic.com/v1"
DEFAULT_CLAUDE_MODEL = "claude-3-5-haiku-latest"
# Small CPU models on a home server can take a while.
TIMEOUT_SECONDS = 180
# Providers answer 502/503/504 on transient gateway/overload errors and 429 on rate limits.
RETRY_STATUSES = {429, 500, 502, 503, 504}
RETRY_DELAYS = (2.0, 5.0)
# Calls kept in the log; older than 24 hours or beyond 200 are deleted as new ones arrive.
KEEP_CALLS = 200

Purpose = Literal[
    "suggestions",
    "persona",
    "themes",
    "watchability",
    "reception",
    "moods",
    "why",
    "ask",
    "check",
    "test",
    "clash",
    "remakes",
]
ToggleablePurpose = Literal[
    "why",
    "watchability",
    "reception",
    "themes",
    "remakes",
    "clash",
    "ask",
    "suggestions",
    "persona",
    "moods",
]
TOGGLEABLE_PURPOSES: tuple[ToggleablePurpose, ...] = (
    "why",
    "watchability",
    "reception",
    "themes",
    "remakes",
    "clash",
    "ask",
    "suggestions",
    "persona",
    "moods",
)
ProviderName = Literal["ollama", "gemini", "openai", "claude"]
PROVIDERS: tuple[ProviderName, ...] = ("ollama", "gemini", "openai", "claude")

_OPENAI_SUB_ID_RE = re.compile(r"^openai:[a-z0-9_-]{1,40}$")


@dataclass
class OpenAIEndpoint:
    id: str
    name: str
    base_url: str
    api_key: str
    model: str
    models: list[str]


def is_openai_provider(provider: str) -> bool:
    """Whether a provider ID refers to the primary or a named OpenAI-compatible endpoint."""
    return provider == "openai" or bool(_OPENAI_SUB_ID_RE.match(provider))


def is_valid_provider_id(provider: str) -> bool:
    """Whether a provider ID is a built-in provider or a valid OpenAI-compatible endpoint ID."""
    return provider in PROVIDERS or is_openai_provider(provider)


def infer_openai_name(base_url: str | None) -> str:
    """Pick a short, readable default display name from an OpenAI-compatible base URL."""
    url = clean_openai_base_url(base_url) or DEFAULT_OPENAI_URL
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if "openrouter.ai" in host:
        return "OpenRouter"
    if "groq.com" in host:
        return "Groq"
    if "mistral.ai" in host:
        return "Mistral"
    if host == "api.openai.com":
        return "OpenAI"
    if "together.xyz" in host:
        return "Together"
    if "deepseek.com" in host:
        return "DeepSeek"
    if "fireworks.ai" in host:
        return "Fireworks"
    if "perplexity.ai" in host:
        return "Perplexity"
    if host in ("localhost", "127.0.0.1", "::1"):
        return f"Local ({parsed.port})" if parsed.port else "Local OpenAI"
    if host:
        return host
    return "OpenAI-compatible"


def make_openai_endpoint_id(name: str, base_url: str, existing_ids: set[str]) -> str:
    """Create a unique provider ID for a new OpenAI-compatible endpoint."""
    if "openai" not in existing_ids:
        return "openai"
    raw = (name or "").strip() or infer_openai_name(base_url)
    slug = re.sub(r"[^a-z0-9]+", "-", raw.lower()).strip("-")[:32] or "endpoint"
    candidate = f"openai:{slug}"
    if candidate not in existing_ids:
        return candidate
    suffix = 2
    while f"openai:{slug[:28]}-{suffix}" in existing_ids:
        suffix += 1
    return f"openai:{slug[:28]}-{suffix}"


MODEL_SETTING_FOR: dict[ProviderName, str] = {
    "ollama": OLLAMA_MODEL_SETTING,
    "gemini": GEMINI_MODEL_SETTING,
    "openai": OPENAI_MODEL_SETTING,
    "claude": CLAUDE_MODEL_SETTING,
}
MODELS_SETTING_FOR: dict[ProviderName, str] = {
    "ollama": OLLAMA_MODELS_SETTING,
    "gemini": GEMINI_MODELS_SETTING,
    "openai": OPENAI_MODELS_SETTING,
    "claude": CLAUDE_MODELS_SETTING,
}


class LlmError(Exception):
    pass


class LlmProvider(Protocol):
    # json_reply asks for a reply that is only a JSON object, for prompts that want one.
    # web_search enables provider-native web grounding (e.g. Gemini Google Search) when supported.
    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str: ...


def search_web_results(
    query: str,
    *,
    searxng_url: str | None = None,
    web_search_api_key: str | None = None,
    max_results: int = MAX_SEARCH_RESULTS,
) -> list[dict[str, str]]:
    """Query configured SearXNG or Ollama Web Search API, returning normalized result dicts."""
    clean_query = query.strip()
    if not clean_query:
        return []
    searxng = (searxng_url or "").strip().rstrip("/") or None
    api_key = (web_search_api_key or "").strip() or None
    if searxng:
        try:
            response = httpx.get(
                f"{searxng}/search",
                params={"q": clean_query, "format": "json"},
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            raw = response.json().get("results") or []
            return [
                {
                    "title": str(item.get("title") or ""),
                    "url": str(item.get("url") or ""),
                    "content": str(item.get("content") or ""),
                }
                for item in raw[:max_results]
                if isinstance(item, dict)
            ]
        except (httpx.HTTPError, ValueError) as err:
            log.warning("SearXNG search failed for %r: %s", clean_query, err)
    if api_key:
        try:
            response = httpx.post(
                OLLAMA_WEB_SEARCH_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                json={"query": clean_query, "max_results": max_results},
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            raw = response.json().get("results") or []
            return [
                {
                    "title": str(item.get("title") or ""),
                    "url": str(item.get("url") or ""),
                    "content": str(item.get("content") or ""),
                }
                for item in raw[:max_results]
                if isinstance(item, dict)
            ]
        except (httpx.HTTPError, ValueError) as err:
            log.warning("Ollama web search failed for %r: %s", clean_query, err)
    return []


def search_web_from_settings(
    session: Session,
    query: str,
    *,
    max_results: int = MAX_SEARCH_RESULTS,
) -> list[dict[str, str]]:
    """Run web search using the admin's configured SearXNG or Ollama Web Search settings."""
    searxng_url = get_setting(session, OLLAMA_SEARXNG_URL_SETTING)
    api_key = get_setting(session, OLLAMA_WEB_SEARCH_KEY_SETTING)
    if not ((searxng_url or "").strip() or (api_key or "").strip()):
        return []
    return search_web_results(
        query,
        searxng_url=searxng_url,
        web_search_api_key=api_key,
        max_results=max_results,
    )


class OllamaProvider:
    def __init__(
        self,
        base_url: str,
        model: str,
        *,
        web_search_api_key: str | None = None,
        searxng_url: str | None = None,
    ) -> None:
        self._http = httpx.Client(base_url=base_url.rstrip("/"), timeout=TIMEOUT_SECONDS)
        self._model = model
        self._web_search_api_key = (web_search_api_key or "").strip() or None
        self._searxng_url = (searxng_url or "").strip().rstrip("/") or None
        self.last_call_web_grounded = False

    @property
    def _has_web_search(self) -> bool:
        return bool(self._web_search_api_key or self._searxng_url)

    def _search_searxng(self, query: str) -> list[dict[str, str]]:
        assert self._searxng_url is not None
        response = httpx.get(
            f"{self._searxng_url}/search",
            params={"q": query, "format": "json"},
            timeout=SEARCH_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        raw = response.json().get("results") or []
        return [
            {
                "title": str(item.get("title") or ""),
                "url": str(item.get("url") or ""),
                "content": str(item.get("content") or ""),
            }
            for item in raw[:MAX_SEARCH_RESULTS]
            if isinstance(item, dict)
        ]

    def _search_ollama_api(self, query: str) -> list[dict[str, str]]:
        assert self._web_search_api_key is not None
        response = httpx.post(
            OLLAMA_WEB_SEARCH_URL,
            headers={"Authorization": f"Bearer {self._web_search_api_key}"},
            json={"query": query, "max_results": MAX_SEARCH_RESULTS},
            timeout=SEARCH_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        raw = response.json().get("results") or []
        return [
            {
                "title": str(item.get("title") or ""),
                "url": str(item.get("url") or ""),
                "content": str(item.get("content") or ""),
            }
            for item in raw[:MAX_SEARCH_RESULTS]
            if isinstance(item, dict)
        ]

    def _run_web_search(self, query: str) -> str:
        results: list[dict[str, str]] | None = None
        last_error: Exception | None = None
        if self._searxng_url:
            try:
                results = self._search_searxng(query)
            except (httpx.HTTPError, ValueError) as err:
                last_error = err
                log.warning("SearXNG search failed for %r: %s", query, err)
        if results is None and self._web_search_api_key:
            try:
                results = self._search_ollama_api(query)
            except (httpx.HTTPError, ValueError) as err:
                last_error = err
                log.warning("Ollama web search failed for %r: %s", query, err)
        if results is None:
            return json.dumps({"error": str(last_error or "Search unavailable"), "results": []})
        if results:
            self.last_call_web_grounded = True
        log.info("Ollama web_search query=%r (%d results)", query, len(results))
        return json.dumps({"results": results})

    def _chat(
        self,
        messages: list[dict[str, Any]],
        *,
        json_reply: bool = False,
        with_tools: bool = False,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": self._model,
            "stream": False,
            "messages": messages,
        }
        if with_tools:
            body["tools"] = [WEB_SEARCH_TOOL]
        elif json_reply:
            body["format"] = "json"
        return _post(self._http, "/api/chat", body, "Ollama")

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        self.last_call_web_grounded = False
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": system},
            {"role": "user", "content": prompt},
        ]
        if self._has_web_search:
            for _ in range(MAX_TOOL_ROUNDS):
                try:
                    data = self._chat(messages, with_tools=True)
                except LlmError as err:
                    if "does not support tools" in str(err).lower():
                        break
                    raise
                message = data.get("message") or {}
                tool_calls = message.get("tool_calls") or []
                if not tool_calls:
                    content = str(message.get("content", "")).strip()
                    if not json_reply:
                        return content
                    if content:
                        try:
                            json.loads(content)
                            return content
                        except ValueError:
                            pass
                    break
                messages.append(message)
                for call in tool_calls:
                    fn = (call.get("function") or {}) if isinstance(call, dict) else {}
                    fn_name = fn.get("name")
                    raw_args = fn.get("arguments") or {}
                    if isinstance(raw_args, str):
                        try:
                            args = json.loads(raw_args)
                        except ValueError:
                            args = {}
                    elif isinstance(raw_args, dict):
                        args = raw_args
                    else:
                        args = {}
                    if fn_name == "web_search":
                        query = str(args.get("query", "")).strip()
                        output = (
                            self._run_web_search(query) if query else json.dumps({"results": []})
                        )
                    else:
                        output = json.dumps({"error": f"Unknown tool: {fn_name}"})
                    messages.append({"role": "tool", "content": output})

        data = self._chat(messages, json_reply=json_reply, with_tools=False)
        return str(data.get("message", {}).get("content", "")).strip()


class GeminiProvider:
    def __init__(self, api_key: str, model: str, base_url: str = GEMINI_BASE_URL) -> None:
        self._http = httpx.Client(
            base_url=base_url, timeout=TIMEOUT_SECONDS, headers={"x-goog-api-key": api_key}
        )
        self._model = model
        self.last_call_web_grounded = False

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        self.last_call_web_grounded = False
        use_system_instruction = True
        use_json_mime = json_reply
        use_web_search = web_search
        dropped_json_for_search = False
        path = f"/models/{self._model}:generateContent"

        while True:
            if use_system_instruction:
                body: dict[str, Any] = {
                    "systemInstruction": {"parts": [{"text": system}]},
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                }
            else:
                merged = f"{system}\n\n{prompt}" if system.strip() else prompt
                body = {"contents": [{"role": "user", "parts": [{"text": merged}]}]}
            if use_json_mime:
                # Constrains the reply to well-formed JSON.
                body["generationConfig"] = {"responseMimeType": "application/json"}
            if use_web_search:
                body["tools"] = [{"google_search": {}}]

            try:
                data = _post(self._http, path, body, "Gemini")
                break
            except LlmError as err:
                if "HTTP 400" not in str(err):
                    raise
                lowered = str(err).lower()
                if use_system_instruction and (
                    "developer instruction" in lowered
                    or "system instruction" in lowered
                    or "systeminstruction" in lowered
                ):
                    # Some models on the Gemini API (e.g. Gemma, preview models) reject
                    # systemInstruction; fold it into the user prompt instead.
                    use_system_instruction = False
                    continue
                if use_json_mime and (
                    "mime" in lowered or "response_mime_type" in lowered or "json" in lowered
                ):
                    # Some models reject responseMimeType (alone or combined with google_search).
                    use_json_mime = False
                    dropped_json_for_search = use_web_search
                    continue
                if use_web_search:
                    # Model may not support the google_search tool at all.
                    use_web_search = False
                    if dropped_json_for_search:
                        use_json_mime = True
                        dropped_json_for_search = False
                    continue
                raise
        candidates = data.get("candidates") or []
        first = candidates[0] if candidates else {}
        grounding = first.get("groundingMetadata") if isinstance(first, dict) else None
        if isinstance(grounding, dict) and (
            grounding.get("webSearchQueries") or grounding.get("groundingChunks")
        ):
            self.last_call_web_grounded = True
        parts = first.get("content", {}).get("parts", []) if isinstance(first, dict) else []
        return "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()


def clean_api_key(api_key: str | None) -> str:
    """Strip whitespace, surrounding quotes, and any accidental 'Bearer ' prefix."""
    key = (api_key or "").strip().strip("\"'").strip()
    while key.lower().startswith("bearer "):
        key = key[7:].strip().strip("\"'").strip()
    return key


def clean_openai_base_url(base_url: str | None) -> str:
    """Strip trailing slashes and an accidental '/chat/completions' suffix."""
    url = (base_url or "").strip().rstrip("/")
    if url.lower().endswith("/chat/completions"):
        url = url[: -len("/chat/completions")].rstrip("/")
    return url


def default_openai_model_for(base_url: str | None) -> str:
    if "openrouter.ai" in (base_url or "").lower():
        return DEFAULT_OPENROUTER_MODEL
    return DEFAULT_OPENAI_MODEL


class OpenAICompatibleProvider:
    """Any OpenAI-compatible chat completions API (OpenAI, Groq, OpenRouter, Mistral, LM Studio)."""

    def __init__(self, api_key: str, model: str, base_url: str = DEFAULT_OPENAI_URL) -> None:
        key = clean_api_key(api_key)
        url = clean_openai_base_url(base_url) or DEFAULT_OPENAI_URL
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        self._http = httpx.Client(base_url=url, timeout=TIMEOUT_SECONDS, headers=headers)
        self._model = model

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        body: dict[str, Any] = {
            "model": self._model,
            "max_tokens": DEFAULT_OPENAI_MAX_TOKENS,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": prompt},
            ],
        }
        if json_reply:
            body["response_format"] = {"type": "json_object"}
        try:
            data = _post(self._http, "/chat/completions", body, "OpenAI-compatible")
        except LlmError as err:
            lowered = str(err).lower()
            retry_body = dict(body)
            changed = False
            if json_reply and "response_format" in lowered:
                retry_body.pop("response_format", None)
                changed = True
            if "max_tokens" in lowered:
                retry_body.pop("max_tokens", None)
                if "max_completion_tokens" in lowered:
                    retry_body["max_completion_tokens"] = DEFAULT_OPENAI_MAX_TOKENS
                changed = True
            if "developer instruction" in lowered or "system instruction" in lowered:
                merged = f"{system}\n\n{prompt}" if system.strip() else prompt
                retry_body["messages"] = [{"role": "user", "content": merged}]
                changed = True
            if not changed:
                raise
            data = _post(self._http, "/chat/completions", retry_body, "OpenAI-compatible")
        choices = data.get("choices") or []
        if not choices:
            raise LlmError("OpenAI-compatible returned no choices")
        message = choices[0].get("message") or {}
        content = str(message.get("content") or "").strip()
        if not content:
            if message.get("reasoning_content") or message.get("reasoning"):
                raise LlmError("OpenAI-compatible returned reasoning without a final answer")
            raise LlmError("OpenAI-compatible returned an empty answer")
        return content


class ClaudeProvider:
    """Anthropic Messages API provider."""

    def __init__(self, api_key: str, model: str, base_url: str = CLAUDE_BASE_URL) -> None:
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            timeout=TIMEOUT_SECONDS,
            headers={
                "x-api-key": api_key,
                "anthropic-version": "2023-06-01",
            },
        )
        self._model = model

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        sys_prompt = f"{system}\nReturn only valid JSON." if json_reply else system
        body: dict[str, Any] = {
            "model": self._model,
            "max_tokens": 2048,
            "system": sys_prompt,
            "messages": [{"role": "user", "content": prompt}],
        }
        data = _post(self._http, "/messages", body, "Claude")
        parts = data.get("content") or []
        return "".join(
            p.get("text", "") for p in parts if isinstance(p, dict) and p.get("type") == "text"
        ).strip()


def _post(http: httpx.Client, path: str, body: dict[str, Any], name: str) -> dict[str, Any]:
    for delay in (*RETRY_DELAYS, None):
        try:
            response = http.post(path, json=body)
        except httpx.TransportError as error:
            raise LlmError(f"Couldn't reach {name}: {error}") from error
        if response.status_code not in RETRY_STATUSES or delay is None:
            break
        time.sleep(delay)
    if response.status_code >= 400:
        try:
            detail = response.json().get("error")
            detail = detail.get("message") if isinstance(detail, dict) else detail
        except ValueError:
            detail = None
        raise LlmError(
            f"{name} returned HTTP {response.status_code}: {detail or response.text[:200]}"
        )
    result: dict[str, Any] = response.json()
    return result


_NON_CHAT_MODEL_TOKENS = (
    "whisper",
    "tts-",
    "-tts",
    "dall-e",
    "text-embedding",
    "embedding",
    "moderation",
    "prompt-guard",
    "safeguard",
    "orpheus",
    "babbage",
    "davinci",
    "realtime",
    "transcribe",
    "lyria",
    "imagen",
    "veo-",
    "nano-banana",
    "-image",
    "image-generation",
    "-audio",
    "native-audio",
    "computer-use",
    "robotics",
    "deep-research",
)


def _get_json(
    url: str,
    name: str,
    *,
    headers: dict[str, str] | None = None,
    params: dict[str, str] | None = None,
) -> dict[str, Any]:
    try:
        response = httpx.get(url, headers=headers, params=params, timeout=SEARCH_TIMEOUT_SECONDS)
    except httpx.TransportError as error:
        raise LlmError(f"Couldn't reach {name}: {error}") from error
    if response.status_code >= 400:
        try:
            detail = response.json().get("error")
            detail = detail.get("message") if isinstance(detail, dict) else detail
        except ValueError:
            detail = None
        raise LlmError(
            f"{name} returned HTTP {response.status_code}: {detail or response.text[:200]}"
        )
    try:
        parsed = response.json()
    except ValueError as error:
        raise LlmError(f"{name} returned invalid JSON") from error
    if not isinstance(parsed, dict):
        raise LlmError(f"{name} returned an unexpected response")
    return parsed


ModelTier = Literal["Light", "Medium", "Heavy"]

_PARAM_SIZE_RE = re.compile(r"(?:^|[^a-z0-9])e?(\d+(?:\.\d+)?)b(?:[^a-z0-9]|$)")
_LIGHT_TOKEN_RE = re.compile(
    r"(?:^|[-/:_.])(flash-lite|lite|nano|mini|haiku|instant|tiny|micro|small)(?:$|[-/:_.])"
)
_HEAVY_TOKEN_RE = re.compile(
    r"(?:^|[-/:_.])(opus|sonnet|ultra|compound|gpt-5|gpt-4\.5|deepseek-r1|max|large|pro|o1|o3|o4)(?:$|[-/:_.])"
)


def classify_model_tier(model_id: str, parameter_size: str | None = None) -> ModelTier:
    """Classify a model ID into Light / Medium / Heavy to match AI feature weights."""
    lowered = model_id.lower()
    # Explicit lightweight / fast variants first (e.g. flash-lite, gpt-4o-mini, haiku, instant).
    if "compound-mini" in lowered:
        return "Medium"
    if _LIGHT_TOKEN_RE.search(lowered):
        return "Light"
    # Explicit heavyweight / flagship variants.
    if _HEAVY_TOKEN_RE.search(lowered):
        return "Heavy"
    # Parameter size from Ollama metadata or model name (e.g. 8b, e4b, 20b, 27b, 70b, 120b).
    size_source = (parameter_size or "").lower().strip() or lowered
    match = _PARAM_SIZE_RE.search(size_source)
    if match:
        billions = float(match.group(1))
        if billions <= 20:
            return "Light"
        if billions >= 70:
            return "Heavy"
        return "Medium"
    # Balanced defaults (e.g. gemini-2.5-flash, gpt-4o, gpt-4.1, mistral-medium).
    return "Medium"


def list_available_models(
    provider: str,
    *,
    ollama_url: str | None = None,
    gemini_api_key: str | None = None,
    openai_url: str | None = None,
    openai_api_key: str | None = None,
    claude_api_key: str | None = None,
) -> list[tuple[str, ModelTier]]:
    """Fetch available chat model IDs and their Light/Medium/Heavy tiers from a provider's API."""
    if provider == "ollama":
        base = (ollama_url or "").strip().rstrip("/")
        if not base:
            raise LlmError("Enter an Ollama URL first")
        data = _get_json(f"{base}/api/tags", "Ollama")
        raw = data.get("models") or []
        by_id: dict[str, ModelTier] = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            details = item.get("details")
            param_size = (
                str(details.get("parameter_size") or "").strip()
                if isinstance(details, dict)
                else None
            )
            by_id[name] = classify_model_tier(name, param_size)
        return sorted(by_id.items(), key=lambda pair: pair[0])

    if provider == "gemini":
        key = clean_api_key(gemini_api_key)
        if not key:
            raise LlmError("Enter a Gemini API key first")
        data = _get_json(
            f"{GEMINI_BASE_URL}/models",
            "Gemini",
            headers={"x-goog-api-key": key},
            params={"pageSize": "100"},
        )
        raw = data.get("models") or []
        by_id = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            methods = item.get("supportedGenerationMethods") or []
            if isinstance(methods, list) and "generateContent" not in methods:
                continue
            name = str(item.get("name") or "").strip()
            if name.startswith("models/"):
                name = name[len("models/") :]
            if not name:
                continue
            lowered = name.lower()
            if any(tok in lowered for tok in _NON_CHAT_MODEL_TOKENS):
                continue
            by_id[name] = classify_model_tier(name)
        return sorted(by_id.items(), key=lambda pair: pair[0])

    if is_openai_provider(provider):
        base = clean_openai_base_url(openai_url) or DEFAULT_OPENAI_URL
        key = clean_api_key(openai_api_key)
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        data = _get_json(f"{base}/models", "OpenAI-compatible", headers=headers)
        raw = data.get("data") or []
        by_id = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            if item.get("active") is False:
                continue
            out_mod = item.get("output_modalities")
            if isinstance(out_mod, list) and out_mod and "text" not in out_mod:
                continue
            model_id = str(item.get("id") or "").strip()
            if not model_id:
                continue
            lowered = model_id.lower()
            if any(tok in lowered for tok in _NON_CHAT_MODEL_TOKENS):
                continue
            by_id[model_id] = classify_model_tier(model_id)
        return sorted(by_id.items(), key=lambda pair: pair[0])

    if provider == "claude":
        key = clean_api_key(claude_api_key)
        if not key:
            raise LlmError("Enter an Anthropic API key first")
        data = _get_json(
            f"{CLAUDE_BASE_URL}/models",
            "Claude",
            headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            params={"limit": "100"},
        )
        raw = data.get("data") or []
        by_id = {}
        for item in raw:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("id") or "").strip()
            if model_id:
                by_id[model_id] = classify_model_tier(model_id)
        return sorted(by_id.items(), key=lambda pair: pair[0])

    raise LlmError(f"Unknown provider '{provider}'")


class LoggedProvider:
    """Records each call in the LLM log, in its own transaction, so a call is logged
    even when the caller's work is rolled back."""

    def __init__(
        self,
        inner: LlmProvider,
        session: Session,
        purpose: Purpose,
        provider: str,
        model: str,
        user_id: int | None,
    ) -> None:
        self._inner, self._engine = inner, session.get_bind()
        self._fields = {"purpose": purpose, "provider": provider, "model": model}
        self._user_id = user_id
        self.last_call_web_grounded = False

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        start = time.monotonic()
        reply: str | None = None
        error: str | None = None
        self.last_call_web_grounded = False
        try:
            reply = self._inner.generate(
                system, prompt, json_reply=json_reply, web_search=web_search
            )
            self.last_call_web_grounded = bool(
                getattr(self._inner, "last_call_web_grounded", False)
            )
            return reply
        except LlmError as failure:
            error = str(failure)
            raise
        finally:
            call = LlmCall(
                **self._fields,
                user_id=self._user_id,
                system=system,
                prompt=prompt,
                reply=reply,
                error=error,
                duration_ms=round((time.monotonic() - start) * 1000),
            )
            try:
                with Session(self._engine) as session:
                    session.add(call)
                    session.flush()
                    keep = select(LlmCall.id).order_by(LlmCall.id.desc()).limit(KEEP_CALLS)
                    session.execute(
                        delete(LlmCall).where(
                            (LlmCall.id.not_in(keep))
                            | (LlmCall.created_at < utcnow() - timedelta(days=1))
                        )
                    )
                    session.commit()
            except SQLAlchemyError:
                # The log is for debugging; never fail the call over it.
                log.warning("Couldn't log an LLM call", exc_info=True)


def make_provider(
    session: Session,
    purpose: Purpose,
    provider: str,
    model: str,
    ollama_url: str | None,
    gemini_api_key: str | None,
    user_id: int | None = None,
    *,
    openai_url: str | None = None,
    openai_api_key: str | None = None,
    claude_api_key: str | None = None,
    ollama_web_search_api_key: str | None = None,
    ollama_searxng_url: str | None = None,
) -> LlmProvider:
    inner: LlmProvider
    if provider == "ollama" and ollama_url:
        inner = OllamaProvider(
            ollama_url,
            model,
            web_search_api_key=ollama_web_search_api_key,
            searxng_url=ollama_searxng_url,
        )
    elif provider == "gemini" and gemini_api_key:
        inner = GeminiProvider(gemini_api_key, model)
    elif is_openai_provider(provider) and (openai_api_key or openai_url):
        inner = OpenAICompatibleProvider(
            openai_api_key or "", model, openai_url or DEFAULT_OPENAI_URL
        )
    elif provider == "claude" and claude_api_key:
        inner = ClaudeProvider(claude_api_key, model)
    else:
        raise LlmError(f"{provider} is not fully configured")
    return LoggedProvider(inner, session, purpose, provider, model, user_id)


class FallbackProvider:
    """Asks each provider in turn until one answers."""

    def __init__(self, providers: list[LlmProvider]) -> None:
        self._providers = providers
        self.last_call_web_grounded = False

    def generate(
        self,
        system: str,
        prompt: str,
        *,
        json_reply: bool = False,
        web_search: bool = False,
    ) -> str:
        self.last_call_web_grounded = False
        failure = LlmError("No LLM is configured")
        for provider in self._providers:
            try:
                reply = provider.generate(
                    system, prompt, json_reply=json_reply, web_search=web_search
                )
                self.last_call_web_grounded = bool(
                    getattr(provider, "last_call_web_grounded", False)
                )
                return reply
            except LlmError as error:
                failure = error
        raise failure


def _clean_model_list(items: Any, primary: str = "") -> list[str]:
    cleaned: list[str] = []
    if isinstance(items, list):
        for item in items:
            if isinstance(item, str):
                m = item.strip()
                if m and m not in cleaned:
                    cleaned.append(m)
    p = primary.strip()
    if p and p not in cleaned:
        cleaned.insert(0, p)
    return cleaned


def openai_endpoints(session: Session) -> list[OpenAIEndpoint]:
    """All configured OpenAI-compatible endpoints, with legacy single-endpoint fallback."""
    raw = get_setting(session, OPENAI_ENDPOINTS_SETTING)
    endpoints: list[OpenAIEndpoint] = []
    seen: set[str] = set()
    if raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = []
        if isinstance(parsed, list):
            for item in parsed:
                if not isinstance(item, dict):
                    continue
                ep_id = str(item.get("id") or "").strip()
                if not is_openai_provider(ep_id) or ep_id in seen:
                    continue
                base_url = clean_openai_base_url(str(item.get("base_url") or ""))
                if not base_url:
                    base_url = DEFAULT_OPENAI_URL
                api_key = clean_api_key(str(item.get("api_key") or ""))
                model = str(item.get("model") or "").strip() or default_openai_model_for(base_url)
                models = _clean_model_list(item.get("models"), primary=model)
                name = str(item.get("name") or "").strip() or infer_openai_name(base_url)
                seen.add(ep_id)
                endpoints.append(
                    OpenAIEndpoint(
                        id=ep_id,
                        name=name,
                        base_url=base_url,
                        api_key=api_key,
                        model=model,
                        models=models,
                    )
                )
        return endpoints

    # Legacy single-endpoint fallback when OPENAI_ENDPOINTS_SETTING hasn't been written yet.
    legacy_url = clean_openai_base_url(get_setting(session, OPENAI_URL_SETTING))
    legacy_key = clean_api_key(get_setting(session, OPENAI_KEY_SETTING))
    legacy_model = (get_setting(session, OPENAI_MODEL_SETTING) or "").strip()
    raw_order = [n.strip() for n in (get_setting(session, ORDER_SETTING) or "").split(",")]
    if legacy_url or legacy_key or legacy_model or "openai" in raw_order:
        url = legacy_url or DEFAULT_OPENAI_URL
        model = legacy_model or default_openai_model_for(url)
        legacy_models_raw = get_setting(session, OPENAI_MODELS_SETTING)
        try:
            parsed_models = json.loads(legacy_models_raw) if legacy_models_raw else []
        except ValueError:
            parsed_models = []
        models = _clean_model_list(parsed_models, primary=model)
        endpoints.append(
            OpenAIEndpoint(
                id="openai",
                name=infer_openai_name(url),
                base_url=url,
                api_key=legacy_key,
                model=model,
                models=models,
            )
        )
    return endpoints


def find_openai_endpoint(session: Session, provider_id: str) -> OpenAIEndpoint | None:
    """Look up an OpenAI-compatible endpoint by its provider ID."""
    for ep in openai_endpoints(session):
        if ep.id == provider_id:
            return ep
    return None


def save_openai_endpoints(session: Session, endpoints: list[OpenAIEndpoint]) -> None:
    """Persist all OpenAI-compatible endpoints and keep legacy single-endpoint settings in sync."""
    payload = [
        {
            "id": ep.id,
            "name": ep.name.strip() or infer_openai_name(ep.base_url),
            "base_url": clean_openai_base_url(ep.base_url) or DEFAULT_OPENAI_URL,
            "api_key": clean_api_key(ep.api_key),
            "model": ep.model.strip(),
            "models": _clean_model_list(ep.models, primary=ep.model),
        }
        for ep in endpoints
        if is_openai_provider(ep.id)
    ]
    set_setting(session, OPENAI_ENDPOINTS_SETTING, json.dumps(payload) if payload else None)
    primary = next((ep for ep in endpoints if ep.id == "openai"), None) or (
        endpoints[0] if endpoints else None
    )
    if primary is None:
        set_setting(session, OPENAI_URL_SETTING, None)
        set_setting(session, OPENAI_KEY_SETTING, None)
        set_setting(session, OPENAI_MODEL_SETTING, None)
        set_setting(session, OPENAI_MODELS_SETTING, None)
    else:
        set_setting(session, OPENAI_URL_SETTING, primary.base_url)
        set_setting(session, OPENAI_KEY_SETTING, primary.api_key or None)
        set_setting(session, OPENAI_MODEL_SETTING, primary.model or None)
        set_setting(
            session,
            OPENAI_MODELS_SETTING,
            json.dumps(primary.models) if primary.models else None,
        )


def llm_order(session: Session) -> list[str]:
    """The providers in use, first choice first."""
    raw = [name.strip() for name in (get_setting(session, ORDER_SETTING) or "").split(",")]
    known_openai = {ep.id for ep in openai_endpoints(session)}
    result: list[str] = []
    for name in raw:
        if not name or name in result:
            continue
        if name in ("ollama", "gemini", "claude") or (
            is_openai_provider(name) and (name in known_openai or name == "openai")
        ):
            result.append(name)
    return result


def disabled_purposes(session: Session) -> list[ToggleablePurpose]:
    """AI call purposes manually turned off in Settings."""
    names = {
        name.strip()
        for name in (get_setting(session, DISABLED_PURPOSES_SETTING) or "").split(",")
        if name.strip()
    }
    return [purpose for purpose in TOGGLEABLE_PURPOSES if purpose in names]


def is_purpose_enabled(session: Session, purpose: Purpose) -> bool:
    """Whether this AI call purpose is allowed to run."""
    if purpose not in TOGGLEABLE_PURPOSES:
        return True
    return purpose not in disabled_purposes(session)


def model_for(session: Session, name: str) -> str:
    if name == "ollama":
        return get_setting(session, OLLAMA_MODEL_SETTING) or ""
    if is_openai_provider(name):
        ep = find_openai_endpoint(session, name)
        if ep is not None:
            return ep.model or default_openai_model_for(ep.base_url)
        return get_setting(session, OPENAI_MODEL_SETTING) or default_openai_model_for(
            get_setting(session, OPENAI_URL_SETTING)
        )
    if name == "claude":
        return get_setting(session, CLAUDE_MODEL_SETTING) or DEFAULT_CLAUDE_MODEL
    return get_setting(session, GEMINI_MODEL_SETTING) or DEFAULT_GEMINI_MODEL


def models_for(session: Session, name: str) -> list[str]:
    """All saved models for a provider, always including its primary model if set."""
    if is_openai_provider(name):
        ep = find_openai_endpoint(session, name)
        if ep is not None:
            return _clean_model_list(ep.models, primary=ep.model)
        return []
    if name not in MODELS_SETTING_FOR:
        return []
    provider_name: ProviderName = name
    raw = get_setting(session, MODELS_SETTING_FOR[provider_name])
    models: list[str] = []
    if raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = []
        if isinstance(parsed, list):
            for item in parsed:
                if isinstance(item, str):
                    clean = item.strip()
                    if clean and clean not in models:
                        models.append(clean)
    primary = (get_setting(session, MODEL_SETTING_FOR[provider_name]) or "").strip()
    if primary and primary not in models:
        models.insert(0, primary)
    if not models and name in llm_order(session):
        fallback = model_for(session, name).strip()
        if fallback:
            models.append(fallback)
    return models


def set_models_for(session: Session, name: str, models: list[str]) -> list[str]:
    """Persist a provider's deduplicated list of saved models."""
    cleaned = _clean_model_list(models)
    if is_openai_provider(name):
        eps = openai_endpoints(session)
        for ep in eps:
            if ep.id == name:
                ep.models = cleaned
                break
        save_openai_endpoints(session, eps)
        return cleaned
    if name not in MODELS_SETTING_FOR:
        return cleaned
    provider_name: ProviderName = name
    set_setting(
        session, MODELS_SETTING_FOR[provider_name], json.dumps(cleaned) if cleaned else None
    )
    return cleaned


def purpose_models(session: Session) -> dict[ToggleablePurpose, tuple[str, str]]:
    """Per-purpose (provider, model) overrides configured by an admin."""
    raw = get_setting(session, PURPOSE_MODELS_SETTING)
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    result: dict[ToggleablePurpose, tuple[str, str]] = {}
    for purpose in TOGGLEABLE_PURPOSES:
        entry = parsed.get(purpose)
        if not isinstance(entry, dict):
            continue
        provider = entry.get("provider")
        model = entry.get("model")
        if (
            isinstance(provider, str)
            and is_valid_provider_id(provider)
            and isinstance(model, str)
            and model.strip()
        ):
            result[purpose] = (provider, model.strip())
    return result


def set_purpose_models(session: Session, mapping: dict[ToggleablePurpose, tuple[str, str]]) -> None:
    """Persist per-purpose (provider, model) overrides."""
    payload: dict[str, dict[str, str]] = {}
    for purpose in TOGGLEABLE_PURPOSES:
        entry = mapping.get(purpose)
        if entry is None:
            continue
        provider, model = entry
        clean = model.strip()
        if is_valid_provider_id(provider) and clean:
            payload[purpose] = {"provider": provider, "model": clean}
    set_setting(session, PURPOSE_MODELS_SETTING, json.dumps(payload) if payload else None)


def provider_from_settings(
    session: Session, purpose: Purpose, user_id: int | None = None
) -> LlmProvider | None:
    """The LLMs set up in Settings, in the admin's order, or None when none or disabled."""
    if not is_purpose_enabled(session, purpose):
        return None
    active_order = llm_order(session)
    if not active_order:
        return None
    targets: list[tuple[str, str]] = []
    if purpose in TOGGLEABLE_PURPOSES:
        override = purpose_models(session).get(purpose)
        if override is not None and override[0] in active_order:
            targets.append(override)
    for name in active_order:
        pair = (name, model_for(session, name))
        if pair not in targets:
            targets.append(pair)
    ep_map = {ep.id: ep for ep in openai_endpoints(session)}
    providers: list[LlmProvider] = []
    for name, model in targets:
        ep = ep_map.get(name) if is_openai_provider(name) else None
        providers.append(
            make_provider(
                session,
                purpose,
                name,
                model,
                get_setting(session, OLLAMA_URL_SETTING),
                get_setting(session, GEMINI_KEY_SETTING),
                user_id,
                openai_url=(
                    ep.base_url if ep is not None else get_setting(session, OPENAI_URL_SETTING)
                ),
                openai_api_key=(
                    ep.api_key if ep is not None else get_setting(session, OPENAI_KEY_SETTING)
                ),
                claude_api_key=get_setting(session, CLAUDE_KEY_SETTING),
                ollama_web_search_api_key=get_setting(session, OLLAMA_WEB_SEARCH_KEY_SETTING),
                ollama_searxng_url=get_setting(session, OLLAMA_SEARXNG_URL_SETTING),
            )
        )
    if not providers:
        return None
    return providers[0] if len(providers) == 1 else FallbackProvider(providers)
