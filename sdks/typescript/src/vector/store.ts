/**
 * Vector store operations aligned with HeliosDB Nano v5 (/v1/vectors/* + ApiResponse)
 */

import type { HeliosDB } from '../client/heliosdb';
import { HeliosDBError } from '../errors';
import type { VectorEntry, VectorSearchOptions, VectorSearchResult, VectorStoreInfo } from '../types';

export interface VectorStoreConfig {
  dimension?: number;
  dimensions?: number;
  metric?: 'cosine' | 'euclidean' | 'dot_product';
  indexType?: string;
  createIfMissing?: boolean;
}

interface ApiResponse<T> {
  success?: boolean;
  data?: T;
  error?: { message?: string; code?: string } | string;
}

function unwrapApi<T>(payload: ApiResponse<T> | T): T {
  if (payload && typeof payload === 'object' && 'success' in (payload as ApiResponse<T>)) {
    const wrapped = payload as ApiResponse<T>;
    if (!wrapped.success) {
      const errMsg =
        typeof wrapped.error === 'object' && wrapped.error !== null
          ? wrapped.error.message ?? 'Vector API error'
          : String(wrapped.error ?? 'Vector API error');
      throw new HeliosDBError(errMsg);
    }
    return wrapped.data as T;
  }
  return payload as T;
}

function toVectorStoreInfo(data: {
  name: string;
  dimensions?: number;
  dimension?: number;
  metric: string;
  index_type?: string;
  vector_count: number;
  created_at?: number | string;
}): VectorStoreInfo {
  const dims = data.dimensions ?? data.dimension ?? 0;
  const createdMs =
    typeof data.created_at === 'number'
      ? data.created_at < 1e12
        ? data.created_at * 1000
        : data.created_at
      : Date.parse(String(data.created_at ?? Date.now()));
  return {
    name: data.name,
    dimensions: dims,
    dimension: dims,
    metric: data.metric as 'cosine' | 'euclidean' | 'dot_product',
    indexType: data.index_type ?? 'hnsw',
    vectorCount: data.vector_count ?? 0,
    createdAt: new Date(createdMs),
  };
}

export class VectorStore {
  private info?: VectorStoreInfo | undefined;

  constructor(
    private readonly client: HeliosDB,
    readonly name: string,
    private readonly config?: VectorStoreConfig
  ) {}

  private targetDimensions(): number | undefined {
    return this.config?.dimensions ?? this.config?.dimension;
  }

  private async ensureExists(): Promise<void> {
    if (this.info) return;
    try {
      this.info = await this.getInfo();
    } catch {
      const dims = this.targetDimensions();
      if (dims && this.config?.createIfMissing !== false) {
        await this.create();
      } else {
        throw new Error(`Vector store '${this.name}' does not exist and dimensions not specified`);
      }
    }
  }

  async getInfo(): Promise<VectorStoreInfo> {
    const raw = await this.client._request<ApiResponse<Parameters<typeof toVectorStoreInfo>[0]>>(
      'GET',
      `/v1/vectors/stores/${this.name}`
    );
    return toVectorStoreInfo(unwrapApi(raw));
  }

  private async create(): Promise<void> {
    const dims = this.targetDimensions();
    if (!dims) throw new Error('Dimensions are required to create vector store');
    const body: Record<string, unknown> = {
      name: this.name,
      dimensions: dims,
      metric: this.config?.metric ?? 'cosine',
    };
    if (this.config?.indexType !== undefined) body.index_type = this.config.indexType;
    const raw = await this.client._request<ApiResponse<Parameters<typeof toVectorStoreInfo>[0]>>(
      'POST',
      '/v1/vectors/stores',
      body
    );
    this.info = toVectorStoreInfo(unwrapApi(raw));
  }

  async insert(
    vectors: number[][],
    opts?: { ids?: string[]; metadata?: Record<string, unknown>[]; namespace?: string }
  ): Promise<string[]> {
    await this.ensureExists();
    const body: Record<string, unknown> = { vectors };
    if (opts?.ids !== undefined) body.ids = opts.ids;
    if (opts?.metadata !== undefined) body.metadata = opts.metadata;
    if (opts?.namespace !== undefined) body.namespace = opts.namespace;
    const raw = await this.client._request<ApiResponse<{ ids?: string[] }>>(
      'POST',
      `/v1/vectors/stores/${this.name}/vectors`,
      body
    );
    return unwrapApi(raw)?.ids ?? [];
  }

  async upsert(vectors: VectorEntry[], opts?: { namespace?: string }): Promise<number> {
    await this.ensureExists();
    const normalized = vectors.map((entry) => {
      const item: Record<string, unknown> = {
        id: entry.id,
        values: entry.values ?? entry.vector,
      };
      if (entry.metadata !== undefined) item.metadata = entry.metadata;
      return item;
    });
    const body: Record<string, unknown> = { vectors: normalized };
    if (opts?.namespace !== undefined) body.namespace = opts.namespace;
    const raw = await this.client._request<ApiResponse<{ upserted_count?: number }>>(
      'POST',
      `/v1/vectors/stores/${this.name}/upsert`,
      body
    );
    return unwrapApi(raw)?.upserted_count ?? normalized.length;
  }

  async fetch(ids: string[], namespace?: string): Promise<VectorEntry[]> {
    await this.ensureExists();
    if (ids.length === 0) return [];
    const params = namespace ? { namespace } : undefined;
    const raw = await this.client._request<ApiResponse<Array<{ id: string; values?: number[]; metadata?: Record<string, unknown> }>>>(
      'GET',
      `/v1/vectors/stores/${this.name}/vectors/${ids.join(',')}`,
      undefined,
      params
    );
    return (unwrapApi(raw) ?? []).map((e) => {
      const entry: VectorEntry = { id: e.id };
      if (e.values !== undefined) {
        entry.values = e.values;
        entry.vector = e.values;
      }
      if (e.metadata !== undefined) entry.metadata = e.metadata;
      return entry;
    });
  }

  async search(vector: number[], options?: VectorSearchOptions): Promise<VectorSearchResult[]> {
    await this.ensureExists();
    const body: Record<string, unknown> = {
      vector,
      top_k: options?.topK ?? 10,
      include_metadata: options?.includeMetadata ?? true,
    };
    if (options?.minScore !== undefined) body.min_score = options.minScore;
    if (options?.filter !== undefined) body.filter = options.filter;
    if (options?.includeValues !== undefined || options?.includeVectors !== undefined) {
      body.include_values = options.includeValues ?? options.includeVectors;
    }
    if (options?.namespace !== undefined) body.namespace = options.namespace;

    const raw = await this.client._request<
      ApiResponse<{
        results?: Array<{ id: string; score: number; values?: number[]; vector?: number[]; metadata?: Record<string, unknown> }>;
      }>
    >('POST', `/v1/vectors/stores/${this.name}/search`, body);

    return (unwrapApi(raw)?.results ?? []).map((r) => {
      const out: VectorSearchResult = { id: r.id, score: r.score, metadata: r.metadata ?? {} };
      const vec = r.values ?? r.vector;
      if (vec !== undefined) {
        out.values = vec;
        out.vector = vec;
      }
      return out;
    });
  }

  async searchText(text: string, options?: VectorSearchOptions): Promise<VectorSearchResult[]> {
    await this.ensureExists();
    const body: Record<string, unknown> = {
      text,
      top_k: options?.topK ?? 10,
      include_metadata: options?.includeMetadata ?? true,
    };
    if (options?.filter !== undefined) body.filter = options.filter;
    if (options?.namespace !== undefined) body.namespace = options.namespace;

    const raw = await this.client._request<
      ApiResponse<{ results?: Array<{ id: string; score: number; values?: number[]; metadata?: Record<string, unknown> }> }>
    >('POST', `/v1/vectors/stores/${this.name}/search/text`, body);
    return (unwrapApi(raw)?.results ?? []).map((r) => ({
      id: r.id,
      score: r.score,
      metadata: r.metadata ?? {},
      ...(r.values !== undefined ? { values: r.values, vector: r.values } : {}),
    }));
  }

  async searchHybrid(opts: {
    text?: string;
    vector?: number[];
    topK?: number;
    alpha?: number;
    filter?: Record<string, unknown>;
    namespace?: string;
  }): Promise<VectorSearchResult[]> {
    await this.ensureExists();
    const body: Record<string, unknown> = {
      top_k: opts.topK ?? 10,
      alpha: opts.alpha ?? 0.5,
    };
    if (opts.text !== undefined) body.text = opts.text;
    if (opts.vector !== undefined) body.vector = opts.vector;
    if (opts.filter !== undefined) body.filter = opts.filter;
    if (opts.namespace !== undefined) body.namespace = opts.namespace;
    const raw = await this.client._request<
      ApiResponse<{ results?: Array<{ id: string; score: number; values?: number[]; metadata?: Record<string, unknown> }> }>
    >('POST', `/v1/vectors/stores/${this.name}/search/hybrid`, body);
    return (unwrapApi(raw)?.results ?? []).map((r) => ({
      id: r.id,
      score: r.score,
      metadata: r.metadata ?? {},
      ...(r.values !== undefined ? { values: r.values, vector: r.values } : {}),
    }));
  }

  async addTexts(
    texts: string[],
    options?: { metadatas?: Record<string, unknown>[]; ids?: string[]; namespace?: string }
  ): Promise<string[]> {
    await this.ensureExists();
    const body: Record<string, unknown> = { texts };
    if (options?.metadatas !== undefined) body.metadatas = options.metadatas;
    if (options?.ids !== undefined) body.ids = options.ids;
    if (options?.namespace !== undefined) body.namespace = options.namespace;
    const raw = await this.client._request<ApiResponse<{ ids?: string[] }>>(
      'POST',
      `/v1/vectors/stores/${this.name}/texts`,
      body
    );
    return unwrapApi(raw)?.ids ?? [];
  }

  async delete(ids: string[], opts?: { filter?: Record<string, unknown>; deleteAll?: boolean; namespace?: string }): Promise<number> {
    await this.ensureExists();
    const body: Record<string, unknown> = { ids };
    if (opts?.filter !== undefined) body.filter = opts.filter;
    if (opts?.deleteAll !== undefined) body.delete_all = opts.deleteAll;
    if (opts?.namespace !== undefined) body.namespace = opts.namespace;
    const raw = await this.client._request<ApiResponse<{ deleted_count?: number }>>(
      'POST',
      `/v1/vectors/stores/${this.name}/delete`,
      body
    );
    return unwrapApi(raw)?.deleted_count ?? ids.length;
  }

  async drop(): Promise<void> {
    await this.client._request('DELETE', `/v1/vectors/stores/${this.name}`);
    this.info = undefined;
  }

  async count(): Promise<number> {
    const info = await this.getInfo();
    return info.vectorCount;
  }
}
