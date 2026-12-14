"""Small shared chat-model adapter for cloud and LAN/offline deployments."""
from __future__ import annotations

import os
from types import SimpleNamespace

import requests


class OllamaChatModel:
    """LangChain-like ``invoke`` adapter for Ollama's local HTTP API."""

    def __init__(self, model: str, base_url: str, timeout: float):
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def invoke(self, prompt: str):
        response = requests.post(
            f"{self.base_url}/api/chat",
            json={
                "model": self.model,
                "messages": [{"role": "user", "content": prompt}],
                "stream": False,
                "think": False,
                "options": {"temperature": 0},
            },
            timeout=self.timeout,
        )
        response.raise_for_status()
        result = response.json()
        message = result.get("message") or {}
        usage = {
            "prompt_tokens": result.get("prompt_eval_count"),
            "completion_tokens": result.get("eval_count"),
        }
        return SimpleNamespace(
            content=message.get("content", ""),
            response_metadata={
                "token_usage": {key: value for key, value in usage.items() if value is not None},
                "finish_reason": result.get("done_reason"),
            },
        )


class UnavailableChatModel:
    def __init__(self, reason: str):
        self.reason = reason

    def invoke(self, prompt: str):
        raise RuntimeError(self.reason)


def provider_name() -> str:
    return os.environ.get("NAVIKA_LLM_PROVIDER", "groq").strip().lower()


def create_chat_model(*, model: str, temperature: float, max_tokens: int, request_timeout: float | None = None):
    """Create a provider adapter without requiring credentials at import time."""
    provider = provider_name()
    offline = os.environ.get("NAVIKA_OFFLINE_MODE", "false").strip().lower() in {"1", "true", "yes", "on"}
    if provider in {"ollama", "local"}:
        return OllamaChatModel(
            model=os.environ.get("NAVIKA_LOCAL_LLM_MODEL", "qwen3:4b"),
            base_url=os.environ.get("NAVIKA_OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
            timeout=float(os.environ.get("NAVIKA_LOCAL_LLM_TIMEOUT", "180")),
        )
    if provider == "groq":
        if offline:
            return UnavailableChatModel("NAVIKA_OFFLINE_MODE=true requires NAVIKA_LLM_PROVIDER=ollama.")
        from langchain_groq import ChatGroq

        options = {"model": model, "temperature": temperature, "max_tokens": max_tokens}
        if request_timeout is not None:
            options["request_timeout"] = request_timeout
        return ChatGroq(**options)
    return UnavailableChatModel("NAVIKA_LLM_PROVIDER must be 'groq' or 'ollama'.")


def provider_readiness() -> dict:
    """Return provider configuration and, for Ollama, a live local check."""
    provider = provider_name()
    if provider == "groq":
        return {
            "provider": provider,
            "configured": bool(os.environ.get("GROQ_API_KEY")) and os.environ.get("NAVIKA_OFFLINE_MODE", "false").lower() not in {"1", "true", "yes", "on"},
            "connected": None,
            "model": "qwen/qwen3.8-27b",
        }
    if provider in {"ollama", "local"}:
        base_url = os.environ.get("NAVIKA_OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
        model = os.environ.get("NAVIKA_LOCAL_LLM_MODEL", "qwen3:4b")
        try:
            response = requests.get(f"{base_url}/api/tags", timeout=3)
            response.raise_for_status()
            installed = {item.get("name") for item in response.json().get("models", [])}
            installed.update(item.get("model") for item in response.json().get("models", []))
            return {
                "provider": "ollama",
                "configured": True,
                "connected": True,
                "model": model,
                "model_available": model in installed,
            }
        except requests.RequestException:
            return {"provider": "ollama", "configured": True, "connected": False, "model": model, "model_available": False}
    return {"provider": provider, "configured": False, "connected": False, "model_available": False}
