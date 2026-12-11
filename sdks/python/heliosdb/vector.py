"""Vector store operations aligned with HeliosDB Nano v5 (/v1/vectors/* + ApiResponse)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Optional, Union

from heliosdb.exceptions import HeliosDBError, NotFoundError
from heliosdb.models import VectorEntry, VectorSearchResult
from heliosdb.models import VectorStore as VectorStoreModel

if TYPE_CHECKING:
    from heliosdb.client import HeliosDB


def _unwrap_api_data(payload: Any) -> Any:
    if isinstance(payload, dict) and "success" in payload:
        if not payload.get("success", False):
            err = payload.get("error") or {}
            msg = err.get("message") if isinstance(err, dict) else str(err or "Vector API error")
            code = err.get("code") if isinstance(err, dict) else None
            raise HeliosDBError(msg or "Vector API error", code=code, details={"error": err})
        return payload.get("data")
    return payload


class VectorStore:
    """High-level handle to a HeliosDB v5 vector store (/v1/vectors/stores/{name})."""

    def __init__(
        self,
        client: "HeliosDB",
        name: str,
        *,
        dimension: int = 1536,
        metric: str = "cosine",
        index_type: str = "hnsw",
        embedding_provider: Optional[Any] = None,
        create_if_missing: bool = True,
    ) -> None:
        self._client = client
        self._name = name
        self._dimension = dimension
        self._metric = metric
        self._index_type = index_type
        self._embedding_provider = embedding_provider
        self._ensured = False

        if create_if_missing:
            self._ensure_exists()

    @property
    def name(self) -> str:
        return self._name

    @property
    def dimension(self) -> int:
        return self._dimension

    @property
    def dimensions(self) -> int:
        return self._dimension

    def _ensure_exists(self) -> None:
        if self._ensured:
            return
        try:
            self._get_info()
            self._ensured = True
        except NotFoundError:
            self._create()
            self._ensured = True

    def _get_info(self) -> VectorStoreModel:
        data = _unwrap_api_data(self._client._request("GET", f"/v1/vectors/stores/{self._name}"))
        return VectorStoreModel.model_validate(data)

    def _create(self) -> VectorStoreModel:
        data = _unwrap_api_data(
            self._client._request(
                "POST",
                "/v1/vectors/stores",
                json={
                    "name": self._name,
                    "dimensions": self._dimension,
                    "metric": self._metric,
                    "index_type": self._index_type,
                },
            )
        )
        return VectorStoreModel.model_validate(data)

    def info(self) -> VectorStoreModel:
        """Fetch current metadata and vector count for this store."""
        return self._get_info()

    def insert(
        self,
        vectors: list[list[float]],
        *,
        ids: Optional[list[str]] = None,
        metadata: Optional[list[dict[str, Any]]] = None,
        namespace: Optional[str] = None,
    ) -> list[str]:
        """Batch-insert parallel arrays of vectors and optional IDs/metadata."""
        self._ensure_exists()
        payload: dict[str, Any] = {"vectors": vectors}
        if ids is not None:
            payload["ids"] = ids
        if metadata is not None:
            payload["metadata"] = metadata
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/vectors", json=payload)
        )
        return list((data or {}).get("ids") or [])

    def upsert(
        self,
        vectors: list[dict[str, Any]],
        *,
        namespace: Optional[str] = None,
    ) -> int:
        """Upsert items ({id, values|vector, metadata?}) into POST .../upsert."""
        self._ensure_exists()
        normalized: list[dict[str, Any]] = []
        for entry in vectors:
            values = entry.get("values") if "values" in entry else entry.get("vector")
            item: dict[str, Any] = {"id": entry["id"], "values": values}
            if entry.get("metadata") is not None:
                item["metadata"] = entry["metadata"]
            normalized.append(item)

        payload: dict[str, Any] = {"vectors": normalized}
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/upsert", json=payload)
        )
        return int((data or {}).get("upserted_count") or len(normalized))

    async def aupsert(
        self,
        vectors: list[dict[str, Any]],
        *,
        namespace: Optional[str] = None,
    ) -> int:
        normalized: list[dict[str, Any]] = []
        for entry in vectors:
            values = entry.get("values") if "values" in entry else entry.get("vector")
            item: dict[str, Any] = {"id": entry["id"], "values": values}
            if entry.get("metadata") is not None:
                item["metadata"] = entry["metadata"]
            normalized.append(item)
        payload: dict[str, Any] = {"vectors": normalized}
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            await self._client._arequest("POST", f"/v1/vectors/stores/{self._name}/upsert", json=payload)
        )
        return int((data or {}).get("upserted_count") or len(normalized))

    def fetch(self, ids: list[str], *, namespace: Optional[str] = None) -> list[VectorEntry]:
        """Fetch stored vectors by ID via GET /v1/vectors/stores/{name}/vectors/{comma_ids}."""
        self._ensure_exists()
        if not ids:
            return []
        joined = ",".join(ids)
        params = {"namespace": namespace} if namespace else None
        data = _unwrap_api_data(
            self._client._request("GET", f"/v1/vectors/stores/{self._name}/vectors/{joined}", params=params)
        )
        return [VectorEntry.model_validate(item) for item in (data or [])]

    def search(
        self,
        vector: list[float],
        top_k: int = 10,
        *,
        min_score: Optional[float] = None,
        filter: Optional[dict[str, Any]] = None,
        include_values: Optional[bool] = None,
        include_metadata: bool = True,
        namespace: Optional[str] = None,
    ) -> list[VectorSearchResult]:
        """Similarity search by precomputed query vector."""
        self._ensure_exists()
        payload: dict[str, Any] = {
            "vector": vector,
            "top_k": top_k,
            "include_metadata": include_metadata,
        }
        if min_score is not None:
            payload["min_score"] = min_score
        if filter is not None:
            payload["filter"] = filter
        if include_values is not None:
            payload["include_values"] = include_values
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/search", json=payload)
        )
        results = (data or {}).get("results") or []
        return [VectorSearchResult.model_validate(r) for r in results]

    async def asearch(
        self,
        vector: list[float],
        top_k: int = 10,
        *,
        min_score: Optional[float] = None,
        filter: Optional[dict[str, Any]] = None,
        include_values: Optional[bool] = None,
        include_metadata: bool = True,
        namespace: Optional[str] = None,
    ) -> list[VectorSearchResult]:
        payload: dict[str, Any] = {
            "vector": vector,
            "top_k": top_k,
            "include_metadata": include_metadata,
        }
        if min_score is not None:
            payload["min_score"] = min_score
        if filter is not None:
            payload["filter"] = filter
        if include_values is not None:
            payload["include_values"] = include_values
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            await self._client._arequest("POST", f"/v1/vectors/stores/{self._name}/search", json=payload)
        )
        results = (data or {}).get("results") or []
        return [VectorSearchResult.model_validate(r) for r in results]

    def add_texts(
        self,
        texts: list[str],
        metadatas: Optional[list[dict[str, Any]]] = None,
        ids: Optional[list[str]] = None,
        *,
        namespace: Optional[str] = None,
    ) -> list[str]:
        """Store raw texts (local embedding provider if configured, else server-side /texts)."""
        self._ensure_exists()
        if self._embedding_provider is not None:
            import uuid

            embeddings = self._embedding_provider.embed_documents(texts)
            assigned_ids = ids or [str(uuid.uuid4()) for _ in texts]
            entries = []
            for idx, (text, vec) in enumerate(zip(texts, embeddings)):
                meta = dict(metadatas[idx]) if metadatas and idx < len(metadatas) else {}
                meta.setdefault("text", text)
                entries.append({"id": assigned_ids[idx], "values": vec, "metadata": meta})
            self.upsert(entries, namespace=namespace)
            return assigned_ids

        payload: dict[str, Any] = {"texts": texts}
        if ids is not None:
            payload["ids"] = ids
        if metadatas is not None:
            payload["metadatas"] = metadatas
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/texts", json=payload)
        )
        return list((data or {}).get("ids") or [])

    async def aadd_texts(
        self,
        texts: list[str],
        metadatas: Optional[list[dict[str, Any]]] = None,
        ids: Optional[list[str]] = None,
        *,
        namespace: Optional[str] = None,
    ) -> list[str]:
        if self._embedding_provider is not None:
            import uuid

            embeddings = self._embedding_provider.embed_documents(texts)
            assigned_ids = ids or [str(uuid.uuid4()) for _ in texts]
            entries = []
            for idx, (text, vec) in enumerate(zip(texts, embeddings)):
                meta = dict(metadatas[idx]) if metadatas and idx < len(metadatas) else {}
                meta.setdefault("text", text)
                entries.append({"id": assigned_ids[idx], "values": vec, "metadata": meta})
            await self.aupsert(entries, namespace=namespace)
            return assigned_ids

        payload: dict[str, Any] = {"texts": texts}
        if ids is not None:
            payload["ids"] = ids
        if metadatas is not None:
            payload["metadatas"] = metadatas
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            await self._client._arequest("POST", f"/v1/vectors/stores/{self._name}/texts", json=payload)
        )
        return list((data or {}).get("ids") or [])

    def similarity_search(
        self,
        query: str,
        top_k: int = 10,
        *,
        filter: Optional[dict[str, Any]] = None,
        include_metadata: bool = True,
        namespace: Optional[str] = None,
    ) -> list[VectorSearchResult]:
        """Semantic text search via local embedding provider or /search/text."""
        self._ensure_exists()
        if self._embedding_provider is not None:
            vec = self._embedding_provider.embed_query(query)
            return self.search(
                vec,
                top_k=top_k,
                filter=filter,
                include_metadata=include_metadata,
                namespace=namespace,
            )

        payload: dict[str, Any] = {
            "text": query,
            "top_k": top_k,
            "include_metadata": include_metadata,
        }
        if filter is not None:
            payload["filter"] = filter
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/search/text", json=payload)
        )
        results = (data or {}).get("results") or []
        return [VectorSearchResult.model_validate(r) for r in results]

    def hybrid_search(
        self,
        *,
        text: Optional[str] = None,
        vector: Optional[list[float]] = None,
        top_k: int = 10,
        alpha: float = 0.5,
        filter: Optional[dict[str, Any]] = None,
        namespace: Optional[str] = None,
    ) -> list[VectorSearchResult]:
        """Hybrid dense + lexical search via POST /v1/vectors/stores/{name}/search/hybrid."""
        self._ensure_exists()
        payload: dict[str, Any] = {"top_k": top_k, "alpha": alpha}
        if text is not None:
            payload["text"] = text
        if vector is not None:
            payload["vector"] = vector
        if filter is not None:
            payload["filter"] = filter
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/search/hybrid", json=payload)
        )
        results = (data or {}).get("results") or []
        return [VectorSearchResult.model_validate(r) for r in results]

    def delete(
        self,
        ids: Optional[list[str]] = None,
        *,
        filter: Optional[dict[str, Any]] = None,
        delete_all: Optional[bool] = None,
        namespace: Optional[str] = None,
    ) -> int:
        """Delete vectors by ID, filter, or delete_all via POST .../delete."""
        self._ensure_exists()
        payload: dict[str, Any] = {}
        if ids is not None:
            payload["ids"] = ids
        if filter is not None:
            payload["filter"] = filter
        if delete_all is not None:
            payload["delete_all"] = delete_all
        if namespace is not None:
            payload["namespace"] = namespace
        data = _unwrap_api_data(
            self._client._request("POST", f"/v1/vectors/stores/{self._name}/delete", json=payload)
        )
        return int((data or {}).get("deleted_count") or (len(ids) if ids else 0))

    def drop(self) -> None:
        """Delete this entire vector store."""
        _unwrap_api_data(self._client._request("DELETE", f"/v1/vectors/stores/{self._name}"))
        self._ensured = False

    def count(self) -> int:
        """Return the number of vectors in the store."""
        return self._get_info().vector_count

    def __repr__(self) -> str:
        return f"VectorStore(name={self._name!r}, dimensions={self._dimension}, metric={self._metric!r})"
