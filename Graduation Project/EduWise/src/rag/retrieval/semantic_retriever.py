# Dense semantic retrieval
# يستقبل سؤال المستخدم، يحوّله إلى Embedding، وبعدها يبحث في FAISS عن أكثر الـ chunks تشابهًا مع السؤال.

from src.rag.embeddings.embedder import TextEmbedder
from src.rag.vector_store.base import BaseVectorStore
<<<<<<< HEAD
=======

>>>>>>> d306de8b715750a5e32a3a38f9f2ab086bf904f6

class SemanticRetriever:
    def __init__(self, vector_store: BaseVectorStore, embedder: TextEmbedder) -> None:
        self.vector_store = vector_store
        self.embedder = embedder

    def retrieve_hits(self, query: str, top_k: int = 5) -> list[tuple[str, float]]:
        """Return the matching chunks with their similarity scores."""
        if not query.strip():
            raise ValueError("Query cannot be empty.")
        query_vec = self.embedder.encode([query], task_type="RETRIEVAL_QUERY")
        return self.vector_store.search(query_vec, top_k=top_k)

    def retrieve(self, query: str, top_k: int = 5) -> str:
        return join_hits(self.retrieve_hits(query, top_k=top_k))


def join_hits(hits: list[tuple[str, float]]) -> str:
    return "\n\n---\n\n".join(text for text, _ in hits)
