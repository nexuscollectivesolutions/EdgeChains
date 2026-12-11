/**
 * Qdrant vector database client for EdgeChains.
 *
 * Talks to the Qdrant REST API directly (https://qdrant.github.io/qdrant/redoc/index.html)
 * using `fetch`, without any Qdrant SDK package, and wraps the calls in an
 * EdgeChains class that mirrors the style of the existing `Supabase` client.
 */

export type QdrantDistance = "Cosine" | "Euclid" | "Dot" | "Manhattan";

export type QdrantPointId = string | number;

export type QdrantPayload = Record<string, any>;

/** A single vector, or a map of named vectors. */
export type QdrantVector = number[] | Record<string, number[]>;

export interface QdrantPoint {
    id: QdrantPointId;
    vector: QdrantVector;
    payload?: QdrantPayload;
}

export interface QdrantScoredPoint {
    id: QdrantPointId;
    version?: number;
    score: number;
    payload?: QdrantPayload | null;
    vector?: QdrantVector | null;
}

export interface QdrantRecord {
    id: QdrantPointId;
    payload?: QdrantPayload | null;
    vector?: QdrantVector | null;
}

/** Qdrant filter object, see https://qdrant.tech/documentation/concepts/filtering/ */
export interface QdrantFilter {
    must?: any[];
    should?: any[];
    must_not?: any[];
    min_should?: any;
}

export interface QdrantVectorParams {
    size: number;
    distance: QdrantDistance;
    on_disk?: boolean;
}

export interface CreateCollectionArgs {
    collectionName: string;
    /** Size of each vector. Ignored when `vectors` is given. */
    vectorSize?: number;
    /** Distance metric. Defaults to "Cosine". Ignored when `vectors` is given. */
    distance?: QdrantDistance;
    /** Full vector config, e.g. named vectors: `{ text: { size: 1536, distance: "Cosine" } }` */
    vectors?: QdrantVectorParams | Record<string, QdrantVectorParams>;
    /** Any other collection settings accepted by Qdrant (hnsw_config, optimizers_config, ...). */
    [key: string]: any;
}

export interface UpsertPointsArgs {
    collectionName: string;
    points: QdrantPoint[];
    /** Wait until the change is applied before returning. Defaults to true. */
    wait?: boolean;
}

export interface InsertVectorDataArgs {
    collectionName: string;
    id?: QdrantPointId;
    embedding: QdrantVector;
    /** Everything else is stored in the point payload (content, metadata, ...). */
    [key: string]: any;
}

export interface SearchArgs {
    collectionName: string;
    vector: number[];
    /** Name of the vector to search when the collection uses named vectors. */
    vectorName?: string;
    limit?: number;
    offset?: number;
    filter?: QdrantFilter;
    scoreThreshold?: number;
    withPayload?: boolean | string[];
    withVector?: boolean | string[];
    params?: Record<string, any>;
}

export interface GetPointsArgs {
    collectionName: string;
    ids: QdrantPointId[];
    withPayload?: boolean | string[];
    withVector?: boolean | string[];
}

export interface DeletePointsArgs {
    collectionName: string;
    ids?: QdrantPointId[];
    filter?: QdrantFilter;
    wait?: boolean;
}

export interface ScrollArgs {
    collectionName: string;
    limit?: number;
    offset?: QdrantPointId | null;
    filter?: QdrantFilter;
    withPayload?: boolean | string[];
    withVector?: boolean | string[];
}

export interface ScrollResult {
    points: QdrantRecord[];
    next_page_offset: QdrantPointId | null;
}

export interface SetPayloadArgs {
    collectionName: string;
    payload: QdrantPayload;
    ids?: QdrantPointId[];
    filter?: QdrantFilter;
    wait?: boolean;
}

export interface CreatePayloadIndexArgs {
    collectionName: string;
    fieldName: string;
    /** "keyword" | "integer" | "float" | "bool" | "geo" | "text" | "datetime" | "uuid", or a schema object */
    fieldSchema: string | Record<string, any>;
    wait?: boolean;
}

export interface QdrantOptions {
    /** Number of retries for network errors, 429 and 5xx responses. Defaults to 3. */
    retries?: number;
    /** Initial backoff in ms, doubled on each retry. Defaults to 500. */
    minTimeout?: number;
    /** Request timeout in ms. Defaults to 30000. */
    timeout?: number;
    /** Custom fetch implementation (useful for tests or non-standard runtimes). */
    fetch?: typeof fetch;
}

/** Error thrown when Qdrant answers with a non-2xx status. */
export class QdrantError extends Error {
    status: number;
    body: any;

    constructor(message: string, status: number, body?: any) {
        super(message);
        this.name = "QdrantError";
        this.status = status;
        this.body = body;
    }
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class Qdrant {
    QDRANT_URL: string;
    QDRANT_API_KEY?: string;
    private retries: number;
    private minTimeout: number;
    private timeout: number;
    private fetchImpl?: typeof fetch;

    /**
     * @param QDRANT_URL - Base URL of the Qdrant server, e.g. http://localhost:6333
     *                     or https://xyz.cloud.qdrant.io:6333. Falls back to env QDRANT_URL.
     * @param QDRANT_API_KEY - API key (Qdrant Cloud or a server started with an api key).
     *                         Falls back to env QDRANT_API_KEY. Optional for local servers.
     */
    constructor(QDRANT_URL?: string, QDRANT_API_KEY?: string, options: QdrantOptions = {}) {
        const url = QDRANT_URL || (typeof process !== "undefined" ? process.env?.QDRANT_URL : "");
        if (!url) {
            throw new Error("Qdrant URL is required (pass it or set QDRANT_URL)");
        }
        this.QDRANT_URL = url.replace(/\/+$/, "");
        this.QDRANT_API_KEY =
            QDRANT_API_KEY || (typeof process !== "undefined" ? process.env?.QDRANT_API_KEY : "");
        this.retries = options.retries ?? 3;
        this.minTimeout = options.minTimeout ?? 500;
        this.timeout = options.timeout ?? 30000;
        this.fetchImpl = options.fetch;
    }

    /**
     * The fetch to use. Resolved on every call rather than once in the constructor, because
     * some servers (e.g. ArakooServer's @hono/node-server) swap the global fetch and stream
     * classes when they start listening, and the native fetch then no longer works.
     */
    private getFetch(): typeof fetch {
        const f = this.fetchImpl ?? (globalThis as any).fetch;
        if (!f) {
            throw new Error("No fetch implementation found; pass options.fetch (Node 18+ has one)");
        }
        return f;
    }

    /**
     * Low-level request helper. Sends JSON, unwraps Qdrant's `{ result, status, time }`
     * envelope and retries network errors, 429 and 5xx responses with exponential backoff.
     */
    async request<T = any>(method: string, path: string, body?: any): Promise<T> {
        const fetchImpl = this.getFetch();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (this.QDRANT_API_KEY) headers["api-key"] = this.QDRANT_API_KEY;

        let lastError: any;
        for (let attempt = 0; attempt <= this.retries; attempt++) {
            if (attempt > 0) {
                await sleep(this.minTimeout * 2 ** (attempt - 1));
            }
            const controller =
                typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), this.timeout) : null;
            let res: Response;
            try {
                res = await fetchImpl(`${this.QDRANT_URL}${path}`, {
                    method,
                    headers,
                    body: body === undefined ? undefined : JSON.stringify(body),
                    signal: controller?.signal,
                } as any);
            } catch (error: any) {
                lastError = error;
                continue; // network error / timeout: retry
            } finally {
                if (timer) clearTimeout(timer);
            }

            const text = await res.text();
            let data: any = undefined;
            if (text) {
                try {
                    data = JSON.parse(text);
                } catch {
                    data = text;
                }
            }

            if (res.ok) {
                return (
                    data && typeof data === "object" && "result" in data ? data.result : data
                ) as T;
            }

            const detail =
                (data && typeof data === "object" && data.status && data.status.error) ||
                (typeof data === "string" ? data : res.statusText);
            lastError = new QdrantError(
                `Qdrant ${method} ${path} failed with status ${res.status}: ${detail}`,
                res.status,
                data
            );
            if (!RETRYABLE_STATUS.has(res.status)) {
                throw lastError;
            }
        }
        throw lastError;
    }

    // ---------------------------------------------------------------- collections

    /** Create a collection. `vectorSize` + `distance` is enough for the common case. */
    async createCollection({
        collectionName,
        vectorSize,
        distance = "Cosine",
        vectors,
        ...rest
    }: CreateCollectionArgs): Promise<boolean> {
        if (!vectors && !vectorSize) {
            throw new Error("createCollection needs either vectorSize or vectors");
        }
        const vectorConfig = vectors ?? { size: vectorSize!, distance };
        return this.request<boolean>("PUT", `/collections/${enc(collectionName)}`, {
            vectors: vectorConfig,
            ...rest,
        });
    }

    /** Get collection info (status, points count, config, ...). */
    async getCollection({ collectionName }: { collectionName: string }): Promise<any> {
        return this.request("GET", `/collections/${enc(collectionName)}`);
    }

    /** List the names of every collection. */
    async listCollections(): Promise<string[]> {
        const res = await this.request<{ collections: { name: string }[] }>("GET", "/collections");
        return (res?.collections ?? []).map((c) => c.name);
    }

    /** Whether a collection exists. */
    async collectionExists({ collectionName }: { collectionName: string }): Promise<boolean> {
        try {
            const res = await this.request<{ exists: boolean }>(
                "GET",
                `/collections/${enc(collectionName)}/exists`
            );
            return !!res?.exists;
        } catch (error: any) {
            // Servers older than v1.8 have no /exists endpoint: fall back to GET collection.
            if (error instanceof QdrantError && error.status === 404) {
                try {
                    await this.getCollection({ collectionName });
                    return true;
                } catch (e: any) {
                    if (e instanceof QdrantError && e.status === 404) return false;
                    throw e;
                }
            }
            throw error;
        }
    }

    /** Delete a collection. */
    async deleteCollection({ collectionName }: { collectionName: string }): Promise<boolean> {
        return this.request<boolean>("DELETE", `/collections/${enc(collectionName)}`);
    }

    /** Create an index on a payload field so filters on it are fast. */
    async createPayloadIndex({
        collectionName,
        fieldName,
        fieldSchema,
        wait = true,
    }: CreatePayloadIndexArgs): Promise<any> {
        return this.request("PUT", `/collections/${enc(collectionName)}/index?wait=${wait}`, {
            field_name: fieldName,
            field_schema: fieldSchema,
        });
    }

    // ---------------------------------------------------------------- points

    /** Insert or update points. */
    async upsertPoints({ collectionName, points, wait = true }: UpsertPointsArgs): Promise<any> {
        return this.request("PUT", `/collections/${enc(collectionName)}/points?wait=${wait}`, {
            points,
        });
    }

    /**
     * Insert one embedding with its content, the same shape as `Supabase.insertVectorData`.
     * Every extra argument (content, metadata, ...) is stored in the point's payload.
     * When no id is given a random UUID is used.
     */
    async insertVectorData({
        collectionName,
        id,
        embedding,
        ...payload
    }: InsertVectorDataArgs): Promise<any> {
        const pointId = id ?? randomUUID();
        const result = await this.upsertPoints({
            collectionName,
            points: [{ id: pointId, vector: embedding, payload }],
        });
        return { id: pointId, ...result };
    }

    /** Nearest-neighbour search. Returns scored points, best first. */
    async search({
        collectionName,
        vector,
        vectorName,
        limit = 10,
        offset,
        filter,
        scoreThreshold,
        withPayload = true,
        withVector = false,
        params,
    }: SearchArgs): Promise<QdrantScoredPoint[]> {
        const body: Record<string, any> = {
            vector: vectorName ? { name: vectorName, vector } : vector,
            limit,
            with_payload: withPayload,
            with_vector: withVector,
        };
        if (offset !== undefined) body.offset = offset;
        if (filter) body.filter = filter;
        if (scoreThreshold !== undefined) body.score_threshold = scoreThreshold;
        if (params) body.params = params;
        return this.request<QdrantScoredPoint[]>(
            "POST",
            `/collections/${enc(collectionName)}/points/search`,
            body
        );
    }

    /**
     * Similarity search that returns payloads, a drop-in for the
     * `Supabase.getDataFromQuery({ functionNameToCall: "match_documents" })` pattern
     * used by the examples. Each row is `{ id, similarity, ...payload }`.
     */
    async getDataFromQuery({
        collectionName,
        query_embedding: queryEmbedding,
        match_count: matchCount = 10,
        similarity_threshold: similarityThreshold,
        filter,
    }: {
        collectionName: string;
        query_embedding: number[];
        match_count?: number;
        similarity_threshold?: number;
        filter?: QdrantFilter;
    }): Promise<any[]> {
        const points = await this.search({
            collectionName,
            vector: queryEmbedding,
            limit: matchCount,
            scoreThreshold: similarityThreshold,
            filter,
            withPayload: true,
        });
        return points.map((p) => ({ id: p.id, similarity: p.score, ...(p.payload ?? {}) }));
    }

    /** Fetch points by id. */
    async getPoints({
        collectionName,
        ids,
        withPayload = true,
        withVector = false,
    }: GetPointsArgs): Promise<QdrantRecord[]> {
        return this.request<QdrantRecord[]>("POST", `/collections/${enc(collectionName)}/points`, {
            ids,
            with_payload: withPayload,
            with_vector: withVector,
        });
    }

    /** Fetch one point by id, or null when it does not exist. */
    async getDataById({
        collectionName,
        id,
    }: {
        collectionName: string;
        id: QdrantPointId;
    }): Promise<QdrantRecord | null> {
        const points = await this.getPoints({ collectionName, ids: [id] });
        return points?.[0] ?? null;
    }

    /** Page through the points of a collection. */
    async scroll({
        collectionName,
        limit = 10,
        offset,
        filter,
        withPayload = true,
        withVector = false,
    }: ScrollArgs): Promise<ScrollResult> {
        const body: Record<string, any> = {
            limit,
            with_payload: withPayload,
            with_vector: withVector,
        };
        if (offset !== undefined && offset !== null) body.offset = offset;
        if (filter) body.filter = filter;
        return this.request<ScrollResult>(
            "POST",
            `/collections/${enc(collectionName)}/points/scroll`,
            body
        );
    }

    /** Count points, optionally matching a filter. */
    async count({
        collectionName,
        filter,
        exact = true,
    }: {
        collectionName: string;
        filter?: QdrantFilter;
        exact?: boolean;
    }): Promise<number> {
        const body: Record<string, any> = { exact };
        if (filter) body.filter = filter;
        const res = await this.request<{ count: number }>(
            "POST",
            `/collections/${enc(collectionName)}/points/count`,
            body
        );
        return res?.count ?? 0;
    }

    /** Merge payload fields into points selected by ids or filter. */
    async setPayload({
        collectionName,
        payload,
        ids,
        filter,
        wait = true,
    }: SetPayloadArgs): Promise<any> {
        if (!ids && !filter) throw new Error("setPayload needs ids or filter");
        const body: Record<string, any> = { payload };
        if (ids) body.points = ids;
        if (filter) body.filter = filter;
        return this.request(
            "POST",
            `/collections/${enc(collectionName)}/points/payload?wait=${wait}`,
            body
        );
    }

    /** Update the payload of one point (same shape as `Supabase.updateById`). */
    async updateById({
        collectionName,
        id,
        updatedContent,
    }: {
        collectionName: string;
        id: QdrantPointId;
        updatedContent: QdrantPayload;
    }): Promise<any> {
        return this.setPayload({ collectionName, payload: updatedContent, ids: [id] });
    }

    /** Delete points by ids or by filter. */
    async deletePoints({
        collectionName,
        ids,
        filter,
        wait = true,
    }: DeletePointsArgs): Promise<any> {
        if (!ids && !filter) throw new Error("deletePoints needs ids or filter");
        const body = ids ? { points: ids } : { filter };
        return this.request(
            "POST",
            `/collections/${enc(collectionName)}/points/delete?wait=${wait}`,
            body
        );
    }

    /** Delete one point by id (same shape as `Supabase.deleteById`). */
    async deleteById({
        collectionName,
        id,
    }: {
        collectionName: string;
        id: QdrantPointId;
    }): Promise<any> {
        return this.deletePoints({ collectionName, ids: [id] });
    }
}

function enc(name: string): string {
    return encodeURIComponent(name);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomUUID(): string {
    const c: any = (globalThis as any).crypto;
    if (c?.randomUUID) return c.randomUUID();
    // RFC 4122 v4 fallback
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
        const r = (Math.random() * 16) | 0;
        const v = ch === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}
