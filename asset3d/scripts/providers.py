"""Model selection and authoring transports. A fresh install uses the calling agent."""
import base64
import hashlib
import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from urllib import error, parse, request

PROVIDERS = ("host", "llamacpp", "openai", "anthropic")
LOOPBACK = {"localhost", "127.0.0.1", "::1"}


class HostReplyNeeded(Exception):
    """The agent running the skill authors this stage with its current model."""


def endpoint_url(value, provider):
    if not value:
        raise ValueError("Choose an API base URL for " + provider + ".")
    value = value.rstrip("/")
    url = parse.urlsplit(value)
    if (not url.hostname or url.scheme not in ("http", "https") or
            url.scheme == "http" and url.hostname not in LOOPBACK or
            url.username or url.password or url.query or url.fragment):
        raise ValueError("Use an HTTPS API URL, or an HTTP loopback URL, without embedded credentials.")
    if provider == "llamacpp" and url.hostname not in LOOPBACK:
        raise ValueError("Use the openai provider for a remote OpenAI-compatible endpoint.")
    return value


class SameOriginRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        src, dst = parse.urlsplit(req.full_url), parse.urlsplit(newurl)
        if (src.scheme, src.netloc) != (dst.scheme, dst.netloc):
            raise ValueError("The model endpoint redirected to another origin. Configure its final URL.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def api(base, path, headers, payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    req = request.Request(base + path, data=body, headers={"Content-Type": "application/json", **headers})
    handlers = [SameOriginRedirect()]
    if parse.urlsplit(base).hostname in LOOPBACK:
        handlers.append(request.ProxyHandler({}))
    try:
        with request.build_opener(*handlers).open(req, timeout=int(os.environ.get("ASSET3D_MODEL_TIMEOUT","1800")) if body else 8) as response:
            return json.load(response)
    except error.HTTPError as exc:
        try:
            detail = str(json.loads(exc.read(4000)).get("error", {}).get("message", ""))[:500]
        except (ValueError, AttributeError):
            detail = ""
        for key in headers.values():
            if len(key) > 15:
                detail = detail.replace(key.removeprefix("Bearer "), "[redacted]")
        raise ValueError(f"Model endpoint {base} returned HTTP {exc.code}. {detail}") from exc
    except (OSError, ValueError) as exc:
        raise ValueError(f"Could not use the model endpoint at {base}. {exc}") from exc


@dataclass(frozen=True)
class Author:
    provider: str
    model: str
    base: str
    work: Path

    def complete(self, stage, messages, response_format, budget, images=()):
        if self.provider == "host":
            task = {"stage": stage, "messages": messages, "response_format": response_format}
            if images:
                task["images"] = [str(Path(p).resolve()) for p in images]
            key = hashlib.sha256(json.dumps([self.model, task], sort_keys=True).encode()).hexdigest()
            folder = self.work / "host" / key
            folder.mkdir(parents=True, exist_ok=True)
            reply = folder / "reply.json"
            if reply.is_file():
                return reply.read_text(encoding="utf-8"), False
            task["reply_file"] = str(reply.resolve())
            with tempfile.NamedTemporaryFile(dir=folder, mode="w", encoding="utf-8", delete=False) as f:
                json.dump(task, f, indent=2, ensure_ascii=False)
            prompt = folder / "request.json"
            os.replace(f.name, prompt)
            raise HostReplyNeeded(f"Read {prompt.resolve()} with the current agent, write its JSON answer to {reply.resolve()}, then repeat the same command.")

        if images:
            blocks = [{"type":"text","text":messages[-1]["content"]}]
            for path in images:
                binary=Path(path).read_bytes()
                mime="image/png" if binary.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg"
                encoded = base64.b64encode(binary).decode("ascii")
                if self.provider == "anthropic":
                    blocks.append({"type":"image","source":{"type":"base64","media_type":mime,"data":encoded}})
                else:
                    blocks.append({"type":"image_url","image_url":{"url":"data:"+mime+";base64,"+encoded}})
            messages = [*messages[:-1], {"role":"user","content":blocks}]

        if self.provider == "anthropic":
            key = os.environ.get("ANTHROPIC_API_KEY")
            token = os.environ.get("ANTHROPIC_AUTH_TOKEN")
            if not (key or token):
                raise ValueError("Set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN for direct Anthropic requests.")
            headers = {"x-api-key": key} if key else {"Authorization": "Bearer " + token}
            headers["anthropic-version"] = "2023-06-01"
            reply = api(self.base, "/messages", headers, {
                "model": self.model, "system": messages[0]["content"],
                "messages": messages[1:], "max_tokens": budget,
            })
            content = "".join(b["text"] for b in reply["content"] if b.get("type") == "text")
            return content, reply.get("stop_reason") == "max_tokens"

        body = {"model": self.model, "messages": messages}
        headers = {}
        if self.provider == "llamacpp":
            creative=stage.startswith("construct-") or stage=="dimensioned-layout-program"
            body.update(max_tokens=budget, temperature=.16 if creative else 0, seed=4133, response_format=response_format,
                        chat_template_kwargs={"enable_thinking": False})
            if creative:body.update(repeat_penalty=1.06,repeat_last_n=192)
        else:
            key = os.environ.get("OPENAI_API_KEY")
            if key:
                headers["Authorization"] = "Bearer " + key
            elif parse.urlsplit(self.base).hostname not in LOOPBACK:
                raise ValueError("Set OPENAI_API_KEY for direct OpenAI requests.")
            body.update(max_completion_tokens=budget)
        choice = api(self.base, "/chat/completions", headers, body)["choices"][0]
        return choice["message"].get("content") or "", choice.get("finish_reason") == "length"


def choose_author(provider, model, base, settings, cache):
    env = os.environ
    provider = provider or env.get("ASSET3D_PROVIDER")
    explicit_base = base or env.get("ASSET3D_BASE_URL")
    if not provider and explicit_base:
        provider = "llamacpp" if parse.urlsplit(explicit_base).hostname in LOOPBACK else "openai"
    provider = provider or settings.get("provider", "host")
    if provider not in PROVIDERS:
        raise ValueError("Choose a provider from " + ", ".join(PROVIDERS))
    saved = settings if settings.get("provider") == provider else {}
    model = model or env.get("ASSET3D_MODEL")
    if provider == "host":
        return Author(provider, model or saved.get("model") or "host", "", cache)
    if provider == "anthropic":
        base = explicit_base or env.get("ANTHROPIC_BASE_URL") or saved.get("base_url") or "https://api.anthropic.com"
        base = endpoint_url(base, provider)
        if not base.endswith("/v1"):
            base += "/v1"
        model = model or env.get("ANTHROPIC_MODEL")
    elif provider == "openai":
        base = endpoint_url(explicit_base or env.get("OPENAI_BASE_URL") or saved.get("base_url") or "https://api.openai.com/v1", provider)
        model = model or env.get("OPENAI_MODEL")
    else:
        base = endpoint_url(explicit_base or saved.get("base_url") or "http://127.0.0.1:8080/v1", provider)
    model = model or saved.get("model")
    if provider == "llamacpp" and not model:
        models = [entry["id"] for entry in api(base, "/models", {}).get("data", [])]
        if len(models) == 1:
            model = models[0]
        else:
            raise ValueError("Select a served model using --model. Available models: " + ", ".join(models))
    if not isinstance(model, str) or not model.strip():
        raise ValueError(f"Choose a model ID for {provider} using --model or ASSET3D_MODEL.")
    return Author(provider, model, base, cache)
