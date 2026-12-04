# Generate text embeddings

import logging
import time

import numpy as np
from google import genai
from google.genai import errors, types

from src.config.settings import settings
<<<<<<< HEAD
=======

logger = logging.getLogger(__name__)

# The Gemini embed API accepts up to 100 texts per request. Sending them in
# batches keeps a long PDF from turning into hundreds of sequential calls.
BATCH_SIZE = 100
MAX_RETRIES = 4
>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6


class TextEmbedder:

    def __init__(self, model_name: str | None = None):
        self.model_name = model_name or settings.embedding_model
        self.embedding_dimension = settings.embedding_dimension

        self.client = genai.Client(
            api_key=settings.gemini_api_key
        )

    def _embed_batch(self, texts: list[str], task_type: str) -> list[list[float]]:
        for attempt in range(MAX_RETRIES + 1):
            try:
                response = self.client.models.embed_content(
                    model=self.model_name,
                    contents=texts,
                    config=types.EmbedContentConfig(
                        task_type=task_type,
                        output_dimensionality=self.embedding_dimension,
                    ),
                )
                vectors = [embedding.values for embedding in response.embeddings]
                if len(vectors) != len(texts):
                    raise ValueError("Embedding count does not match the input batch.")
                return vectors
            except errors.APIError as error:
                # Retry only rate limits and transient server errors.
                retryable = error.code == 429 or (error.code or 0) >= 500
                if not retryable or attempt == MAX_RETRIES:
                    raise
                delay = 2 ** attempt * 2
                logger.warning("Embedding request failed with %s; retrying in %ss.", error.code, delay)
                time.sleep(delay)
        raise RuntimeError("unreachable")

    def encode(
        self,
        texts: list[str],
        task_type: str = "RETRIEVAL_DOCUMENT",
    ) -> np.ndarray:

        if not texts:
            return np.empty(
                (0, self.embedding_dimension),
                dtype=np.float32,
            )

        all_vectors: list[list[float]] = []

        for start in range(0, len(texts), BATCH_SIZE):
            all_vectors.extend(
                self._embed_batch(texts[start:start + BATCH_SIZE], task_type)
            )

        return np.asarray(all_vectors, dtype=np.float32)
