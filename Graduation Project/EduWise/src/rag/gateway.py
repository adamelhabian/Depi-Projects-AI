"""Vercel AI Gateway adapters for the existing exam and retrieval pipeline."""
import logging

import httpx
import numpy as np

logger = logging.getLogger(__name__)


class GatewayError(RuntimeError):
    pass


def _post(client: httpx.Client, path: str, body: dict) -> dict:
    try:
        response = client.post(path, json=body)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError) as error:
        if isinstance(error, httpx.HTTPStatusError):
            logger.warning("AI Gateway %s returned HTTP %s.", path, error.response.status_code)
        raise GatewayError(f"AI Gateway could not complete {path}.") from None


class GatewayEmbedder:
    def __init__(self, client: httpx.Client, model: str):
        self.client = client
        self.model = model

    def encode(self, texts: list[str], task_type: str = "RETRIEVAL_DOCUMENT") -> np.ndarray:
        vectors = []
        # Small batches keep the response under a few MB even for long documents.
        label = "query: " if task_type == "RETRIEVAL_QUERY" else "document: "
        for start in range(0, len(texts), 32):
            batch = texts[start:start + 32]
            result = _post(self.client, "embeddings", {"model": self.model, "input": [label + text for text in batch]})
            items = sorted(result["data"], key=lambda item: item["index"])
            if [item["index"] for item in items] != list(range(len(batch))):
                raise GatewayError("AI Gateway returned unexpected embedding indices.")
            vectors.extend(item["embedding"] for item in items)
        return np.asarray(vectors, dtype=np.float32)


class GatewayLLM:
    def __init__(self, client: httpx.Client):
        self.client = client

    def generate_json_response(self, system_prompt: str, user_prompt: str, temperature: float = 0.7, max_tokens: int = 2500) -> str:
        result = _post(self.client, "chat/completions", {
            "model": "openai/gpt-oss-20b",
            "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        })
        content = result["choices"][0]["message"]["content"]
        if not content:
            raise GatewayError("AI Gateway returned an empty response.")
        return content
