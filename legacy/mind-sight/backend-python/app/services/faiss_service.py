"""
FAISS Semantic Search Service

GPU-accelerated semantic search using FAISS and SentenceTransformer.
Provides fast similarity search for conversation chunks.

Ported from AlignedMindMirror with GPU support.
"""

import os
from typing import List, Dict, Any, Optional
from logging import getLogger
import pickle

import numpy as np

from app.services.device_manager import DeviceManager

logger = getLogger(__name__)


class FaissService:
    """
    Manages FAISS index for semantic search.

    Provides GPU-accelerated similarity search using
    SentenceTransformer embeddings and FAISS IndexFlatIP.
    """

    def __init__(
        self,
        model_name: str = "all-MiniLM-L6-v2",
        device: Optional[str] = None,
        index_path: str = "db/faiss_index.index",
        embedding_dim: int = 384,
    ):
        """
        Initialize the FAISS service.

        Args:
            model_name: SentenceTransformer model name.
            device: Device to use for embeddings.
            index_path: Path to save/load FAISS index.
            embedding_dim: Embedding dimension (384 for all-MiniLM-L6-v2).
        """
        self._model_name = model_name
        self._device = device or DeviceManager.get_device()
        self._index_path = index_path
        self._embedding_dim = embedding_dim

        self._model = None
        self._index = None
        self._chunks: Dict[int, Dict[str, Any]] = {}

        logger.info(
            f"FaissService initialized (device: {self._device}, dim: {embedding_dim})"
        )

    def _load_model(self) -> None:
        """Lazy load the SentenceTransformer model."""
        if self._model is not None:
            return

        try:
            from sentence_transformers import SentenceTransformer

            # Determine torch device
            if self._device == "cuda":
                torch_device = "cuda"
            elif self._device == "mps":
                torch_device = "mps"
            else:
                torch_device = "cpu"

            self._model = SentenceTransformer(self._model_name, device=torch_device)
            logger.info(
                f"Loaded SentenceTransformer: {self._model_name} on {torch_device}"
            )

        except Exception as e:
            logger.error(f"Failed to load SentenceTransformer: {e}")
            raise

    def _load_index(self) -> None:
        """Load or create FAISS index."""
        try:
            import faiss

            if os.path.exists(self._index_path):
                # Load existing index
                self._index = faiss.read_index(self._index_path)
                assert self._index is not None
                logger.info(f"Loaded FAISS index with {self._index.ntotal} vectors")

                # Load chunks metadata
                chunks_path = self._index_path.replace(".index", "_chunks.pkl")
                if os.path.exists(chunks_path):
                    with open(chunks_path, "rb") as f:
                        self._chunks = pickle.load(f)
                    logger.info(f"Loaded {len(self._chunks)} chunk metadata")
            else:
                # Create new index
                # Use IndexFlatIP for inner product (cosine similarity on normalized vectors)
                self._index = faiss.IndexFlatIP(self._embedding_dim)

                # Try to use GPU index if available
                if self._device == "cuda":
                    try:
                        import faiss

                        # Transfer index to GPU
                        res = faiss.StandardGpuResources()
                        self._index = faiss.index_cpu_to_gpu(res, 0, self._index)
                        logger.info("Using GPU-accelerated FAISS index")
                    except Exception as e:
                        logger.warning(f"GPU FAISS not available, using CPU: {e}")

                logger.info(f"Created new FAISS index (dim: {self._embedding_dim})")

        except Exception as e:
            logger.error(f"Failed to load FAISS index: {e}")
            raise

    def _normalize_vector(self, vector: np.ndarray) -> np.ndarray:
        """Normalize vector for cosine similarity."""
        norm = np.linalg.norm(vector)
        if norm > 0:
            return vector / norm
        return vector

    async def add_messages(self, messages: List[Dict[str, Any]]) -> int:
        """
        Add messages to the FAISS index.

        Args:
            messages: List of message dictionaries with 'content' field.

        Returns:
            Number of chunks added to index.
        """
        self._load_model()
        self._load_index()
        assert self._model is not None, "_load_model() failed to initialize _model"
        assert self._index is not None, "_load_index() failed to initialize _index"

        # Chunk messages
        chunks = []
        for msg in messages:
            content = msg.get("content", "")
            if content:
                # Simple chunking by paragraphs
                paragraphs = content.split("\n\n")
                for i, para in enumerate(paragraphs):
                    if len(para.strip()) > 50:  # Minimum chunk size
                        chunks.append(
                            {
                                "text": para.strip(),
                                "source_id": msg.get("id", ""),
                                "timestamp": msg.get("timestamp", 0),
                            }
                        )

        if not chunks:
            return 0

        # Generate embeddings
        texts = [c["text"] for c in chunks]
        embeddings = self._model.encode(texts, convert_to_numpy=True)

        # Normalize embeddings for cosine similarity
        embeddings = np.array([self._normalize_vector(e) for e in embeddings])
        embeddings = embeddings.astype(np.float32)

        # Add to index
        start_idx = self._index.ntotal
        self._index.add(embeddings)

        # Store chunk metadata
        for i, chunk in enumerate(chunks):
            idx = start_idx + i
            self._chunks[idx] = chunk

        logger.info(
            f"Added {len(chunks)} chunks to FAISS index (total: {self._index.ntotal})"
        )
        return len(chunks)

    async def search(
        self,
        query: str,
        top_k: int = 5,
    ) -> List[Dict[str, Any]]:
        """
        Search for similar chunks.

        Args:
            query: Search query text.
            top_k: Number of results to return.

        Returns:
            List of search results with similarity scores.
        """
        self._load_model()
        self._load_index()
        assert self._model is not None, "_load_model() did not initialize _model"
        assert self._index is not None, "_load_index() did not initialize _index"

        if self._index.ntotal == 0:
            return []

        # Generate query embedding
        query_embedding = self._model.encode([query], convert_to_numpy=True)[0]
        query_embedding = self._normalize_vector(query_embedding)
        query_embedding = query_embedding.astype(np.float32).reshape(1, -1)

        # Search
        k = min(top_k, self._index.ntotal)
        distances, indices = self._index.search(query_embedding, k)

        # Build results
        results = []
        for score, idx in zip(distances[0], indices[0]):
            if idx >= 0 and idx in self._chunks:
                chunk = self._chunks[idx]
                results.append(
                    {
                        "text": chunk["text"][:500] + "..."
                        if len(chunk["text"]) > 500
                        else chunk["text"],
                        "score": float(score),
                        "source_id": chunk["source_id"],
                        "timestamp": chunk["timestamp"],
                    }
                )

        return results

    def save_index(self) -> None:
        """Save FAISS index and chunks to disk."""
        if self._index is None:
            return

        try:
            import faiss

            # Create directory if needed
            os.makedirs(os.path.dirname(self._index_path), exist_ok=True)

            # Save index (move to CPU first if on GPU)
            if self._device == "cuda":
                try:
                    cpu_index = faiss.index_gpu_to_cpu(self._index)
                    faiss.write_index(cpu_index, self._index_path)
                except Exception as gpu_err:
                    logger.warning(
                        f"GPU→CPU index conversion failed: {gpu_err}. Attempting direct write."
                    )
                    try:
                        faiss.write_index(self._index, self._index_path)
                    except Exception as write_err:
                        logger.error(f"FAISS index save failed entirely: {write_err}")
                        raise
            else:
                faiss.write_index(self._index, self._index_path)

            # Save chunks metadata
            chunks_path = self._index_path.replace(".index", "_chunks.pkl")
            with open(chunks_path, "wb") as f:
                pickle.dump(self._chunks, f)

            logger.info(f"Saved FAISS index with {self._index.ntotal} vectors")

        except Exception as e:
            logger.error(f"Failed to save FAISS index: {e}")

    def get_stats(self) -> Dict[str, Any]:
        """Get index statistics."""
        return {
            "total_vectors": self._index.ntotal if self._index else 0,
            "embedding_dim": self._embedding_dim,
            "model_name": self._model_name,
            "device": self._device,
            "index_path": self._index_path,
        }

    def search_by_conversation(self, conversation_id: str) -> List[Dict[str, Any]]:
        """
        Retrieve all stored chunks belonging to a specific conversation by source_id.

        Args:
            conversation_id: The conversation ID to filter chunks by.

        Returns:
            List of chunk dictionaries with id, text, timestamp, and index.
        """
        results = []
        for idx, chunk in self._chunks.items():
            if chunk.get("source_id") == conversation_id:
                results.append(
                    {
                        "id": chunk.get("source_id", ""),
                        "text": chunk.get("text", ""),
                        "timestamp": chunk.get("timestamp", 0),
                        "index": idx,
                    }
                )
        return results


__all__ = ["FaissService"]
