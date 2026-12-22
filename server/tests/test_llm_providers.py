import json

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from iwanttowatch.llm import (
    CLAUDE_KEY_SETTING,
    DEFAULT_OPENAI_MAX_TOKENS,
    GEMINI_BASE_URL,
    OLLAMA_WEB_SEARCH_URL,
    OPENAI_KEY_SETTING,
    OPENAI_URL_SETTING,
    ClaudeProvider,
    FallbackProvider,
    GeminiProvider,
    LlmError,
    OllamaProvider,
    OpenAICompatibleProvider,
    llm_order,
    provider_from_settings,
)
from iwanttowatch.models import set_setting


def test_openai_compatible_and_claude_providers(mock: respx.MockRouter) -> None:
    mock.post("https://api.openai.com/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"ok": true}'}}]},
        )
    )
    mock.post("https://api.anthropic.com/v1/messages").mock(
        return_value=httpx.Response(
            200,
            json={"content": [{"type": "text", "text": '{"claude": "yes"}'}]},
        )
    )

    openai = OpenAICompatibleProvider(
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        model="gpt-4o-mini",
    )
    assert openai.generate("system", "hello") == '{"ok": true}'

    claude = ClaudeProvider(api_key="sk-ant-test", model="claude-3-5-haiku-latest")
    assert claude.generate("system", "hello") == '{"claude": "yes"}'


def test_llm_settings_endpoints_support_openai_and_claude(
    client: TestClient, mock: respx.MockRouter
) -> None:
    mock.post("https://api.groq.com/openai/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OK"}}]},
        )
    )
    mock.post("https://api.anthropic.com/v1/messages").mock(
        return_value=httpx.Response(
            200,
            json={"content": [{"type": "text", "text": "OK"}]},
        )
    )

    res_openai = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://api.groq.com/openai/v1",
            "openai_api_key": "gsk-test",
            "model": "llama-3.3-70b-versatile",
        },
    )
    assert res_openai.status_code == 200, res_openai.text
    llm_state = res_openai.json()["llm"]
    assert llm_state["openai_configured"] is True
    assert llm_state["openai_model"] == "llama-3.3-70b-versatile"
    assert "openai" in llm_state["order"]

    res_claude = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "claude",
            "claude_api_key": "sk-ant-test",
            "model": "claude-3-5-haiku-latest",
        },
    )
    assert res_claude.status_code == 200, res_claude.text
    llm_state = res_claude.json()["llm"]
    assert llm_state["claude_configured"] is True
    assert "claude" in llm_state["order"]

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert llm_order(session) == ["openai", "claude"]
        provider = provider_from_settings(session, "test")
        assert provider is not None
        set_setting(session, OPENAI_URL_SETTING, "https://api.groq.com/openai/v1")
        set_setting(session, OPENAI_KEY_SETTING, "gsk-test")
        set_setting(session, CLAUDE_KEY_SETTING, "sk-ant-test")
        session.commit()


def test_ollama_web_search_with_ollama_api(mock: respx.MockRouter) -> None:
    chat_route = mock.post("http://ollama.local:11434/api/chat")
    chat_route.side_effect = [
        httpx.Response(
            200,
            json={
                "message": {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "function": {
                                "name": "web_search",
                                "arguments": {"query": "Empuraan 2025 director"},
                            }
                        }
                    ],
                }
            },
        ),
        httpx.Response(
            200,
            json={"message": {"role": "assistant", "content": "Directed by Prithviraj Sukumaran."}},
        ),
    ]
    search_route = mock.post(OLLAMA_WEB_SEARCH_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "L2: Empuraan",
                        "url": "https://example.com/empuraan",
                        "content": "L2: Empuraan is directed by Prithviraj Sukumaran.",
                    }
                ]
            },
        )
    )

    ollama = OllamaProvider(
        "http://ollama.local:11434",
        "gemma4",
        web_search_api_key="oll-secret-key",
    )
    reply = ollama.generate("You are a movie expert.", "Who directed Empuraan?")
    assert reply == "Directed by Prithviraj Sukumaran."
    assert search_route.called
    assert search_route.calls.last.request.headers["authorization"] == "Bearer oll-secret-key"
    assert json.loads(search_route.calls.last.request.content)["query"] == "Empuraan 2025 director"

    first_chat_body = json.loads(chat_route.calls[0].request.content)
    assert first_chat_body["tools"][0]["function"]["name"] == "web_search"
    second_chat_body = json.loads(chat_route.calls[1].request.content)
    assert second_chat_body["messages"][-1]["role"] == "tool"
    assert "Prithviraj Sukumaran" in second_chat_body["messages"][-1]["content"]


def test_ollama_web_search_searxng_and_fallback_and_json_reply(mock: respx.MockRouter) -> None:
    chat_route = mock.post("http://ollama.local:11434/api/chat")
    chat_route.side_effect = [
        # First generate() call: uses SearXNG directly
        httpx.Response(
            200,
            json={
                "message": {
                    "role": "assistant",
                    "tool_calls": [
                        {
                            "function": {
                                "name": "web_search",
                                "arguments": '{"query": "Bramayugam cast"}',
                            }
                        }
                    ],
                }
            },
        ),
        httpx.Response(
            200,
            json={"message": {"role": "assistant", "content": '{"lead": "Mammootty"}'}},
        ),
        # Second generate() call: SearXNG fails with 502, falls back to Ollama Web Search API
        httpx.Response(
            200,
            json={
                "message": {
                    "role": "assistant",
                    "tool_calls": [
                        {
                            "function": {
                                "name": "web_search",
                                "arguments": {"query": "Aavesham director"},
                            }
                        }
                    ],
                }
            },
        ),
        httpx.Response(
            200,
            json={"message": {"role": "assistant", "content": '{"director": "Jithu Madhavan"}'}},
        ),
    ]
    searxng_route = mock.get("http://searxng.local:8080/search")
    searxng_route.side_effect = [
        httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Bramayugam",
                        "url": "https://example.com/bramayugam",
                        "content": "Stars Mammootty in the lead role.",
                    }
                ]
            },
        ),
        httpx.Response(502, text="Bad Gateway"),
    ]
    ollama_search_route = mock.post(OLLAMA_WEB_SEARCH_URL).mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Aavesham",
                        "url": "https://example.com/aavesham",
                        "content": "Directed by Jithu Madhavan.",
                    }
                ]
            },
        )
    )

    ollama = OllamaProvider(
        "http://ollama.local:11434",
        "gemma4",
        web_search_api_key="oll-fallback-key",
        searxng_url="http://searxng.local:8080/",
    )

    first = ollama.generate("Return JSON.", "Who leads Bramayugam?", json_reply=True)
    assert json.loads(first) == {"lead": "Mammootty"}
    assert searxng_route.call_count == 1
    assert not ollama_search_route.called

    second = ollama.generate("Return JSON.", "Who directed Aavesham?", json_reply=True)
    assert json.loads(second) == {"director": "Jithu Madhavan"}
    assert searxng_route.call_count == 2
    assert ollama_search_route.call_count == 1


def test_ollama_web_search_settings_persistence_and_clearing(
    client: TestClient, mock: respx.MockRouter
) -> None:
    mock.post("http://ollama.local:11434/api/chat").mock(
        return_value=httpx.Response(200, json={"message": {"content": "OK"}})
    )
    res = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "ollama",
            "ollama_url": "http://ollama.local:11434",
            "model": "gemma4",
            "ollama_web_search_api_key": "oll-key-123",
            "ollama_searxng_url": "http://searxng.local:8080/",
        },
    )
    assert res.status_code == 200, res.text
    llm_state = res.json()["llm"]
    assert llm_state["ollama_web_search_configured"] is True
    assert llm_state["ollama_searxng_url"] == "http://searxng.local:8080"
    assert "oll-key-123" not in res.text

    res_clear = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "ollama",
            "ollama_url": "http://ollama.local:11434",
            "model": "gemma4",
            "clear_ollama_web_search_api_key": True,
            "ollama_searxng_url": "",
        },
    )
    assert res_clear.status_code == 200, res_clear.text
    cleared_state = res_clear.json()["llm"]
    assert cleared_state["ollama_web_search_configured"] is False
    assert cleared_state["ollama_searxng_url"] is None


def test_openrouter_auth_and_url_normalization(client: TestClient, mock: respx.MockRouter) -> None:
    mock.post("https://api.groq.com/openai/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OK"}}]},
        )
    )
    openrouter_route = mock.post("https://openrouter.ai/api/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OK"}}]},
        )
    )

    # First configure Groq with a gsk- key.
    res_groq = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://api.groq.com/openai/v1",
            "openai_api_key": "gsk-test",
            "model": "llama-3.3-70b-versatile",
        },
    )
    assert res_groq.status_code == 200

    # Switching Base URL to OpenRouter without entering a new key must not reuse the Groq key.
    res_missing_key = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://openrouter.ai/api/v1",
            "openai_api_key": None,
        },
    )
    assert res_missing_key.status_code == 400
    assert "OpenRouter API key" in res_missing_key.json()["detail"]

    # Entering a non-OpenRouter key for OpenRouter returns a clear message.
    res_wrong_key = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://openrouter.ai/api/v1",
            "openai_api_key": "gsk-wrong",
        },
    )
    assert res_wrong_key.status_code == 400
    assert "sk-or-" in res_wrong_key.json()["detail"]

    # Pasting 'Bearer "sk-or-v1-abc"' and a '/chat/completions' URL is normalized cleanly,
    # and leaving model blank defaults to 'openrouter/free'.
    res_ok = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://openrouter.ai/api/v1/chat/completions",
            "openai_api_key": 'Bearer "sk-or-v1-abc"',
            "model": "",
        },
    )
    assert res_ok.status_code == 200, res_ok.text
    assert openrouter_route.called
    assert openrouter_route.calls.last.request.headers["authorization"] == "Bearer sk-or-v1-abc"
    llm_state = res_ok.json()["llm"]
    assert llm_state["openai_base_url"] == "https://openrouter.ai/api/v1"
    assert llm_state["openai_model"] == "openrouter/free"


def test_gemini_web_search_grounding_and_json_mime_fallback(mock: respx.MockRouter) -> None:
    url = f"{GEMINI_BASE_URL}/models/gemini-2.0-flash:generateContent"
    route = mock.post(url)
    route.side_effect = [
        httpx.Response(
            400,
            json={
                "error": {
                    "message": "Tool use with a response mime type: 'application/json' is unsupported"
                }
            },
        ),
        httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {"parts": [{"text": '{"consensus": "positive"}'}]},
                        "groundingMetadata": {"webSearchQueries": ["Dune 2021 IMDb reviews"]},
                    }
                ]
            },
        ),
    ]

    provider = GeminiProvider("k" * 30, "gemini-2.0-flash")
    reply = provider.generate("Return JSON.", "Dune reception", json_reply=True, web_search=True)
    assert reply == '{"consensus": "positive"}'
    assert provider.last_call_web_grounded is True
    assert route.call_count == 2
    first_body = json.loads(route.calls[0].request.content)
    second_body = json.loads(route.calls[1].request.content)
    assert first_body["tools"] == [{"google_search": {}}]
    assert first_body["generationConfig"] == {"responseMimeType": "application/json"}
    assert second_body["tools"] == [{"google_search": {}}]
    assert "generationConfig" not in second_body


def test_gemini_retries_without_system_instruction_and_json_mime(mock: respx.MockRouter) -> None:
    url = f"{GEMINI_BASE_URL}/models/antigravity-preview-latest:generateContent"
    route = mock.post(url)
    route.side_effect = [
        httpx.Response(
            400,
            json={
                "error": {
                    "message": "Developer instruction is not enabled for models/antigravity-preview-latest"
                }
            },
        ),
        httpx.Response(
            400,
            json={
                "error": {
                    "message": "JSON mode is not enabled for models/antigravity-preview-latest"
                }
            },
        ),
        httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}]},
        ),
    ]

    provider = GeminiProvider("k" * 30, "antigravity-preview-latest")
    reply = provider.generate("Return JSON only.", "Ping", json_reply=True)
    assert reply == '{"ok": true}'
    assert route.call_count == 3

    first_body = json.loads(route.calls[0].request.content)
    second_body = json.loads(route.calls[1].request.content)
    third_body = json.loads(route.calls[2].request.content)

    assert "systemInstruction" in first_body
    assert first_body["generationConfig"] == {"responseMimeType": "application/json"}

    assert "systemInstruction" not in second_body
    assert second_body["contents"][0]["parts"][0]["text"] == "Return JSON only.\n\nPing"
    assert second_body["generationConfig"] == {"responseMimeType": "application/json"}

    assert "systemInstruction" not in third_body
    assert "generationConfig" not in third_body
    assert third_body["contents"][0]["parts"][0]["text"] == "Return JSON only.\n\nPing"


def test_openai_compatible_retries_without_system_message(mock: respx.MockRouter) -> None:
    route = mock.post("https://openrouter.ai/api/v1/chat/completions")
    route.side_effect = [
        httpx.Response(
            400,
            json={"error": {"message": "Developer instruction is not enabled for models/gemma-3"}},
        ),
        httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OK"}}]},
        ),
    ]

    provider = OpenAICompatibleProvider(
        api_key="sk-or-v1-test",
        model="google/gemma-3-27b-it:free",
        base_url="https://openrouter.ai/api/v1",
    )
    assert provider.generate("Be brief.", "Say OK") == "OK"
    assert route.call_count == 2
    second_body = json.loads(route.calls[1].request.content)
    assert second_body["messages"] == [{"role": "user", "content": "Be brief.\n\nSay OK"}]


def test_openai_compatible_rejects_reasoning_only_and_falls_back(mock: respx.MockRouter) -> None:
    openrouter_route = mock.post("https://openrouter.ai/api/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "",
                            "reasoning": "**Analyzing user profile preferences** I am examining...",
                        }
                    }
                ]
            },
        )
    )
    mock.post(f"{GEMINI_BASE_URL}/models/gemini-2.0-flash:generateContent").mock(
        return_value=httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "+ Sharp satire."}]}}]},
        )
    )

    primary = OpenAICompatibleProvider(
        api_key="sk-or-v1-test",
        model="google/gemini-4-hydrogen",
        base_url="https://openrouter.ai/api/v1",
    )
    with pytest.raises(LlmError, match="reasoning without a final answer"):
        primary.generate("system", "prompt")

    sent_body = json.loads(openrouter_route.calls.last.request.content)
    assert sent_body["max_tokens"] == DEFAULT_OPENAI_MAX_TOKENS

    fallback = FallbackProvider([primary, GeminiProvider("k" * 30, "gemini-2.0-flash")])
    assert fallback.generate("system", "prompt") == "+ Sharp satire."


def test_openai_compatible_retries_max_completion_tokens(mock: respx.MockRouter) -> None:
    route = mock.post("https://api.openai.com/v1/chat/completions")
    route.side_effect = [
        httpx.Response(
            400,
            json={
                "error": {
                    "message": "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
                }
            },
        ),
        httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OK"}}]},
        ),
    ]

    provider = OpenAICompatibleProvider(
        api_key="sk-test",
        model="o3-mini",
        base_url="https://api.openai.com/v1",
    )
    assert provider.generate("system", "hello") == "OK"
    assert route.call_count == 2
    first_body = json.loads(route.calls[0].request.content)
    second_body = json.loads(route.calls[1].request.content)
    assert first_body["max_tokens"] == DEFAULT_OPENAI_MAX_TOKENS
    assert "max_tokens" not in second_body
    assert second_body["max_completion_tokens"] == DEFAULT_OPENAI_MAX_TOKENS


def test_openai_compatible_retries_gateway_errors(
    mock: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    import iwanttowatch.llm as llm_module

    monkeypatch.setattr(llm_module, "RETRY_DELAYS", (0.0, 0.0))
    route = mock.post("https://openrouter.ai/api/v1/chat/completions")
    route.side_effect = [
        httpx.Response(504, json={"error": {"message": "The operation was aborted"}}),
        httpx.Response(502, json={"error": {"message": "Bad gateway"}}),
        httpx.Response(200, json={"choices": [{"message": {"content": "Recovered"}}]}),
    ]

    provider = OpenAICompatibleProvider(
        api_key="sk-or-v1-test",
        model="google/gemma-4-31b-it:free",
        base_url="https://openrouter.ai/api/v1",
    )
    assert provider.generate("system", "hello") == "Recovered"
    assert route.call_count == 3


def test_multiple_models_per_provider_and_purpose_model_routing(
    client: TestClient, mock: respx.MockRouter
) -> None:
    flash_route = mock.post(f"{GEMINI_BASE_URL}/models/gemini-2.5-flash-lite:generateContent").mock(
        return_value=httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "from-flash"}]}}]},
        )
    )
    pro_route = mock.post(f"{GEMINI_BASE_URL}/models/gemini-2.5-pro:generateContent").mock(
        return_value=httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "from-pro"}]}}]},
        )
    )
    ollama_route = mock.post("http://ollama.local:11434/api/chat").mock(
        return_value=httpx.Response(200, json={"message": {"content": "from-ollama"}})
    )

    # Add Gemini with first model (becomes default).
    res1 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "gemini",
            "gemini_api_key": "g-test-key",
            "model": "gemini-2.5-flash-lite",
        },
    )
    assert res1.status_code == 200, res1.text
    llm_state = res1.json()["llm"]
    assert llm_state["gemini_model"] == "gemini-2.5-flash-lite"
    assert llm_state["gemini_models"] == ["gemini-2.5-flash-lite"]

    # Add a second Gemini model without replacing the default.
    res2 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "gemini",
            "model": "gemini-2.5-pro",
            "set_as_default": False,
        },
    )
    assert res2.status_code == 200, res2.text
    llm_state = res2.json()["llm"]
    assert llm_state["gemini_model"] == "gemini-2.5-flash-lite"
    assert llm_state["gemini_models"] == ["gemini-2.5-flash-lite", "gemini-2.5-pro"]

    # Add Ollama with two models.
    res3 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "ollama",
            "ollama_url": "http://ollama.local:11434",
            "model": "gemma4:e4b",
        },
    )
    assert res3.status_code == 200, res3.text
    res4 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "ollama",
            "ollama_url": "http://ollama.local:11434",
            "model": "qwen3:14b",
            "set_as_default": False,
        },
    )
    assert res4.status_code == 200, res4.text
    assert res4.json()["llm"]["ollama_models"] == ["gemma4:e4b", "qwen3:14b"]

    # Reject unknown model in purpose_models.
    bad_purpose = client.put(
        "/api/v1/settings/llm/purposes",
        json={"purpose_models": {"suggestions": {"provider": "gemini", "model": "not-saved"}}},
    )
    assert bad_purpose.status_code == 400

    # Assign gemini-2.5-pro to suggestions and ollama qwen3:14b to themes.
    set_purposes = client.put(
        "/api/v1/settings/llm/purposes",
        json={
            "purpose_models": {
                "suggestions": {"provider": "gemini", "model": "gemini-2.5-pro"},
                "themes": {"provider": "ollama", "model": "qwen3:14b"},
            }
        },
    )
    assert set_purposes.status_code == 200, set_purposes.text
    assert set_purposes.json()["llm"]["purpose_models"] == {
        "suggestions": {"provider": "gemini", "model": "gemini-2.5-pro"},
        "themes": {"provider": "ollama", "model": "qwen3:14b"},
    }

    # Verify routing: suggestions -> gemini-2.5-pro, why -> default (gemini-2.5-flash-lite),
    # themes -> ollama qwen3:14b.
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        suggestions_llm = provider_from_settings(session, "suggestions")
        assert suggestions_llm is not None
        assert suggestions_llm.generate("sys", "hi") == "from-pro"

        why_llm = provider_from_settings(session, "why")
        assert why_llm is not None
        assert why_llm.generate("sys", "hi") == "from-flash"

        themes_llm = provider_from_settings(session, "themes")
        assert themes_llm is not None
        assert themes_llm.generate("sys", "hi") == "from-ollama"
        assert json.loads(ollama_route.calls.last.request.content)["model"] == "qwen3:14b"

        # If the pinned model fails, it falls back to the default order (gemini-2.5-flash-lite).
        pro_route.mock(return_value=httpx.Response(429, text="quota"))
        fallback_reply = suggestions_llm.generate("sys", "hi")
        assert fallback_reply == "from-flash"
        assert flash_route.called

    # Switch default model on Gemini.
    sw = client.put(
        "/api/v1/settings/llm/gemini/default-model",
        json={"model": "gemini-2.5-pro"},
    )
    assert sw.status_code == 200, sw.text
    assert sw.json()["llm"]["gemini_model"] == "gemini-2.5-pro"

    # Removing gemini-2.5-pro promotes gemini-2.5-flash-lite back to default
    # and clears the suggestions override.
    rem = client.delete("/api/v1/settings/llm/gemini/models", params={"model": "gemini-2.5-pro"})
    assert rem.status_code == 200, rem.text
    after_rem = rem.json()["llm"]
    assert after_rem["gemini_model"] == "gemini-2.5-flash-lite"
    assert after_rem["gemini_models"] == ["gemini-2.5-flash-lite"]
    assert "suggestions" not in after_rem["purpose_models"]
    assert after_rem["purpose_models"]["themes"] == {"provider": "ollama", "model": "qwen3:14b"}

    # Cannot remove the last remaining model while the provider is active.
    rem_last = client.delete(
        "/api/v1/settings/llm/gemini/models", params={"model": "gemini-2.5-flash-lite"}
    )
    assert rem_last.status_code == 400


def test_multiple_openai_compatible_endpoints_and_routing(
    client: TestClient, mock: respx.MockRouter
) -> None:
    openrouter_route = mock.post("https://openrouter.ai/api/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": "from-openrouter"}}]},
        )
    )
    groq_route = mock.post("https://api.groq.com/openai/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={"choices": [{"message": {"content": "from-groq"}}]},
        )
    )

    # Create first OpenAI-compatible endpoint (OpenRouter) -> id 'openai'.
    res1 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_base_url": "https://openrouter.ai/api/v1",
            "openai_api_key": "sk-or-v1-first",
            "model": "google/gemma-3-27b-it:free",
            "create_new_openai": True,
        },
    )
    assert res1.status_code == 200, res1.text
    llm1 = res1.json()["llm"]
    assert len(llm1["openai_endpoints"]) == 1
    ep1 = llm1["openai_endpoints"][0]
    assert ep1["id"] == "openai"
    assert ep1["name"] == "OpenRouter"
    assert ep1["base_url"] == "https://openrouter.ai/api/v1"
    assert ep1["models"] == ["google/gemma-3-27b-it:free"]

    # Create second OpenAI-compatible endpoint (Groq) -> id 'openai:groq'.
    res2 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai",
            "openai_name": "Groq",
            "openai_base_url": "https://api.groq.com/openai/v1",
            "openai_api_key": "gsk-second",
            "model": "llama-3.3-70b-versatile",
            "create_new_openai": True,
        },
    )
    assert res2.status_code == 200, res2.text
    llm2 = res2.json()["llm"]
    assert [ep["id"] for ep in llm2["openai_endpoints"]] == ["openai", "openai:groq"]
    assert llm2["order"] == ["openai", "openai:groq"]
    # Secrets are never returned.
    assert "sk-or-v1-first" not in res2.text
    assert "gsk-second" not in res2.text

    # Add a second model to Groq without losing its key or changing its default.
    res3 = client.put(
        "/api/v1/settings/llm",
        json={
            "provider": "openai:groq",
            "openai_base_url": "https://api.groq.com/openai/v1",
            "model": "llama-3.1-8b-instant",
            "set_as_default": False,
        },
    )
    assert res3.status_code == 200, res3.text
    groq_ep = next(ep for ep in res3.json()["llm"]["openai_endpoints"] if ep["id"] == "openai:groq")
    assert groq_ep["model"] == "llama-3.3-70b-versatile"
    assert groq_ep["models"] == ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"]

    # Pin 'why' to Groq's fast 8b model and 'suggestions' to OpenRouter.
    res_p = client.put(
        "/api/v1/settings/llm/purposes",
        json={
            "purpose_models": {
                "why": {"provider": "openai:groq", "model": "llama-3.1-8b-instant"},
                "suggestions": {"provider": "openai", "model": "google/gemma-3-27b-it:free"},
            }
        },
    )
    assert res_p.status_code == 200, res_p.text

    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        why_llm = provider_from_settings(session, "why")
        assert why_llm is not None
        assert why_llm.generate("sys", "hi") == "from-groq"
        assert groq_route.calls.last.request.headers["authorization"] == "Bearer gsk-second"
        assert json.loads(groq_route.calls.last.request.content)["model"] == "llama-3.1-8b-instant"

        sugg_llm = provider_from_settings(session, "suggestions")
        assert sugg_llm is not None
        assert sugg_llm.generate("sys", "hi") == "from-openrouter"
        assert (
            openrouter_route.calls.last.request.headers["authorization"] == "Bearer sk-or-v1-first"
        )

    # Deleting the Groq endpoint removes it from endpoints, order, and purpose_models.
    deleted = client.delete("/api/v1/settings/llm/openai-endpoints/openai:groq")
    assert deleted.status_code == 200, deleted.text
    after = deleted.json()["llm"]
    assert [ep["id"] for ep in after["openai_endpoints"]] == ["openai"]
    assert after["order"] == ["openai"]
    assert "why" not in after["purpose_models"]
    assert after["purpose_models"]["suggestions"] == {
        "provider": "openai",
        "model": "google/gemma-3-27b-it:free",
    }


def test_fetch_available_models_for_all_providers(
    client: TestClient, mock: respx.MockRouter
) -> None:
    mock.get("https://api.groq.com/openai/v1/models").mock(
        return_value=httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "qwen/qwen3.8-27b",
                        "active": True,
                        "output_modalities": ["text"],
                    },
                    {
                        "id": "openai/gpt-oss-120b",
                        "active": True,
                        "output_modalities": ["text"],
                    },
                    {
                        "id": "openai/gpt-oss-20b",
                        "active": True,
                        "output_modalities": ["text"],
                    },
                    {
                        "id": "whisper-large-v3",
                        "active": True,
                        "output_modalities": ["transcription"],
                    },
                    {
                        "id": "canopylabs/orpheus-v1-english",
                        "active": True,
                        "output_modalities": ["speech"],
                    },
                    {
                        "id": "meta-llama/llama-prompt-guard-2-86m",
                        "active": True,
                        "output_modalities": ["text"],
                    },
                    {
                        "id": "openai/gpt-oss-safeguard-20b",
                        "active": True,
                        "output_modalities": ["text"],
                    },
                    {
                        "id": "retired-model",
                        "active": False,
                        "output_modalities": ["text"],
                    },
                ]
            },
        )
    )
    mock.get("http://ollama.local:11434/api/tags").mock(
        return_value=httpx.Response(
            200,
            json={"models": [{"name": "qwen3:14b"}, {"name": "gemma4:e4b"}]},
        )
    )
    mock.get(f"{GEMINI_BASE_URL}/models").mock(
        return_value=httpx.Response(
            200,
            json={
                "models": [
                    {
                        "name": "models/gemini-2.5-pro",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/gemini-nano-banana-3",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/gemini-3.1-flash-lite-image",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/lyria-4",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/text-embedding-004",
                        "supportedGenerationMethods": ["embedContent"],
                    },
                ]
            },
        )
    )
    mock.get("https://api.anthropic.com/v1/models").mock(
        return_value=httpx.Response(
            200,
            json={"data": [{"id": "claude-sonnet-4-5"}, {"id": "claude-3-5-haiku-latest"}]},
        )
    )

    res_groq = client.post(
        "/api/v1/settings/llm/models/fetch",
        json={
            "provider": "openai",
            "openai_base_url": "https://api.groq.com/openai/v1",
            "openai_api_key": "gsk-live",
            "create_new_openai": True,
        },
    )
    assert res_groq.status_code == 200, res_groq.text
    assert res_groq.json()["models"] == [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "qwen/qwen3.8-27b",
    ]
    assert res_groq.json()["details"] == [
        {"id": "openai/gpt-oss-120b", "tier": "Heavy"},
        {"id": "openai/gpt-oss-20b", "tier": "Light"},
        {"id": "qwen/qwen3.8-27b", "tier": "Medium"},
    ]

    res_ollama = client.post(
        "/api/v1/settings/llm/models/fetch",
        json={"provider": "ollama", "ollama_url": "http://ollama.local:11434"},
    )
    assert res_ollama.status_code == 200, res_ollama.text
    assert res_ollama.json()["models"] == ["gemma4:e4b", "qwen3:14b"]
    assert res_ollama.json()["details"] == [
        {"id": "gemma4:e4b", "tier": "Light"},
        {"id": "qwen3:14b", "tier": "Light"},
    ]

    res_gemini = client.post(
        "/api/v1/settings/llm/models/fetch",
        json={"provider": "gemini", "gemini_api_key": "g-key"},
    )
    assert res_gemini.status_code == 200, res_gemini.text
    assert res_gemini.json()["models"] == ["gemini-2.5-pro"]
    assert res_gemini.json()["details"] == [{"id": "gemini-2.5-pro", "tier": "Heavy"}]

    res_claude = client.post(
        "/api/v1/settings/llm/models/fetch",
        json={"provider": "claude", "claude_api_key": "sk-ant-test"},
    )
    assert res_claude.status_code == 200, res_claude.text
    assert res_claude.json()["models"] == ["claude-3-5-haiku-latest", "claude-sonnet-4-5"]
    assert res_claude.json()["details"] == [
        {"id": "claude-3-5-haiku-latest", "tier": "Light"},
        {"id": "claude-sonnet-4-5", "tier": "Heavy"},
    ]
