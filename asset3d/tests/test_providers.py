"""Check author selection and request formats without contacting a model service."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from providers import HostReplyNeeded, choose_author


class ProviderTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.cache = Path(self.directory.name)
        self.messages = [{"role": "system", "content": "Return a JSON object."},
                         {"role": "user", "content": "A gearbox"}]
        self.fmt = {"type": "json_object"}

    def choose(self, provider=None, model=None, base=None, settings=None):
        return choose_author(provider, model, base, settings or {}, self.cache)

    @patch.dict(os.environ, {"OPENAI_API_KEY": "example", "ANTHROPIC_API_KEY": "example"}, clear=True)
    @patch("providers.api", side_effect=AssertionError("The host must not contact an endpoint"))
    def test_new_install_uses_current_agent_and_resumes(self, api):
        author = self.choose()
        with self.assertRaises(HostReplyNeeded):
            author.complete("brief.txt", self.messages, self.fmt, 300)
        f = next(self.cache.rglob("request.json"))
        req = json.loads(f.read_text())
        self.assertEqual(req["messages"], self.messages)
        Path(req["reply_file"]).write_text('{"family":"planetary"}')
        self.assertEqual(author.complete("brief.txt", self.messages, self.fmt, 300), ('{"family":"planetary"}', False))
        self.assertFalse(api.called)

    @patch.dict(os.environ, {"ASSET3D_PROVIDER": "openai", "OPENAI_MODEL": "chosen-model"}, clear=True)
    def test_invocation_then_environment_then_personal_choice(self):
        saved = {"provider": "llamacpp", "model": "local-model", "base_url": "http://localhost:9012/v1"}
        self.assertEqual(self.choose("host", settings=saved).provider, "host")
        self.assertEqual(self.choose(settings=saved).model, "chosen-model")
        del os.environ["ASSET3D_PROVIDER"]
        author = self.choose(settings=saved)
        self.assertEqual((author.provider, author.model, author.base), ("llamacpp", "local-model", saved["base_url"]))

    @patch.dict(os.environ, {}, clear=True)
    @patch("providers.api")
    def test_local_server_can_serve_any_model(self, api):
        api.return_value = {"data": [{"id": "different-model"}]}
        author = self.choose(base="http://localhost:9876/v1")
        self.assertEqual((author.provider, author.model), ("llamacpp", "different-model"))
        api.return_value = {"data": [{"id": "a"}, {"id": "b"}]}
        with self.assertRaisesRegex(ValueError, "Select a served model"):
            self.choose("llamacpp", base=author.base)
        self.assertEqual(self.choose("llamacpp", "b", author.base).model, "b")

    @patch.dict(os.environ, {"OPENAI_API_KEY": "openai-example", "ANTHROPIC_API_KEY": "claude-example"}, clear=True)
    @patch("providers.api")
    def test_cloud_requests_use_native_messages_and_separate_credentials(self, api):
        author = self.choose("openai", "my-gpt")
        api.return_value = {"choices": [{"message": {"content": "{}"}, "finish_reason": "length"}]}
        self.assertEqual(author.complete("brief.txt", self.messages, self.fmt, 400), ("{}", True))
        base, path, headers, payload = api.call_args.args
        self.assertEqual((base, path), ("https://api.openai.com/v1", "/chat/completions"))
        self.assertEqual(headers, {"Authorization": "Bearer openai-example"})
        self.assertEqual(payload, {"model": "my-gpt", "messages": self.messages, "max_completion_tokens": 400})

        author = self.choose("anthropic", "my-claude")
        api.return_value = {"content": [{"type": "thinking"}, {"type": "text", "text": "{}"}], "stop_reason": "end_turn"}
        self.assertEqual(author.complete("brief.txt", self.messages, self.fmt, 400), ("{}", False))
        base, path, headers, payload = api.call_args.args
        self.assertEqual((base, path), ("https://api.anthropic.com/v1", "/messages"))
        self.assertEqual(headers["x-api-key"], "claude-example")
        self.assertNotIn("Authorization", headers)
        self.assertEqual(payload, {"model":"my-claude", "system":self.messages[0]["content"],
                                   "messages":self.messages[1:], "max_tokens":400})


if __name__ == "__main__":
    unittest.main()
