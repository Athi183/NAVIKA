import os
import unittest
from unittest.mock import patch

from interaction.chat_model import OllamaChatModel, create_chat_model, provider_readiness


class OllamaAdapterTests(unittest.TestCase):
    @patch("interaction.chat_model.requests.post")
    def test_invoke_returns_langchain_compatible_response(self, post):
        class Response:
            def raise_for_status(self):
                pass

            def json(self):
                return {
                    "message": {"content": "Local answer"},
                    "prompt_eval_count": 12,
                    "eval_count": 4,
                    "done_reason": "stop",
                }

        post.return_value = Response()
        model = OllamaChatModel("qwen3:4b", "http://127.0.0.1:11434/", 30)
        result = model.invoke("Hello")

        self.assertEqual(result.content, "Local answer")
        self.assertEqual(result.response_metadata["token_usage"]["prompt_tokens"], 12)
        post.assert_called_once_with(
            "http://127.0.0.1:11434/api/chat",
            json={
                "model": "qwen3:4b",
                "messages": [{"role": "user", "content": "Hello"}],
                "stream": False,
                "think": False,
                "options": {"temperature": 0},
            },
            timeout=30,
        )

    @patch.dict(os.environ, {"NAVIKA_LLM_PROVIDER": "ollama", "NAVIKA_LOCAL_LLM_MODEL": "qwen3:4b"})
    def test_factory_selects_local_provider_without_groq_key(self):
        model = create_chat_model(model="unused", temperature=0, max_tokens=10)
        self.assertIsInstance(model, OllamaChatModel)

    @patch.dict(os.environ, {"NAVIKA_LLM_PROVIDER": "groq", "GROQ_API_KEY": "", "NAVIKA_OFFLINE_MODE": "true"})
    def test_offline_mode_does_not_report_groq_as_configured(self):
        self.assertFalse(provider_readiness()["configured"])


if __name__ == "__main__":
    unittest.main()
