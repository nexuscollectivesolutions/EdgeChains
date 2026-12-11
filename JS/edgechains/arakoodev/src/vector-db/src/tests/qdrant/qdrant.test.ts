import { Qdrant, QdrantError } from "../../../../../dist/vector-db/src/lib/qdrant/qdrant.js";

const URL = "http://localhost:6333";

type Call = { url: string; init: any };

function mockFetch(responses: Array<{ status?: number; body?: any } | Error>) {
    const calls: Call[] = [];
    const fn = jest.fn(async (url: string, init: any) => {
        calls.push({ url, init });
        const next = responses.shift();
        if (!next) throw new Error("unexpected request " + url);
        if (next instanceof Error) throw next;
        const status = next.status ?? 200;
        const text = next.body === undefined ? "" : JSON.stringify(next.body);
        return {
            ok: status >= 200 && status < 300,
            status,
            statusText: "status " + status,
            text: async () => text,
        } as any;
    });
    return { fn, calls };
}

const ok = (result: any) => ({ body: { result, status: "ok", time: 0.001 } });

describe("Qdrant client", () => {
    it("requires a url", () => {
        const prev = process.env.QDRANT_URL;
        delete process.env.QDRANT_URL;
        expect(() => new Qdrant("", "", { fetch: jest.fn() as any })).toThrow(/URL is required/);
        if (prev !== undefined) process.env.QDRANT_URL = prev;
    });

    it("sends the api-key header and strips trailing slashes", async () => {
        const { fn, calls } = mockFetch([ok(true)]);
        const q = new Qdrant(URL + "///", "secret-key", { fetch: fn as any });
        await q.deleteCollection({ collectionName: "docs" });
        expect(calls[0].url).toBe(`${URL}/collections/docs`);
        expect(calls[0].init.method).toBe("DELETE");
        expect(calls[0].init.headers["api-key"]).toBe("secret-key");
    });

    it("omits the api-key header when no key is set", async () => {
        const prev = process.env.QDRANT_API_KEY;
        delete process.env.QDRANT_API_KEY;
        const { fn, calls } = mockFetch([ok({ collections: [{ name: "a" }, { name: "b" }] })]);
        const q = new Qdrant(URL, undefined, { fetch: fn as any });
        expect(await q.listCollections()).toEqual(["a", "b"]);
        expect(calls[0].init.headers["api-key"]).toBeUndefined();
        if (prev !== undefined) process.env.QDRANT_API_KEY = prev;
    });

    it("creates a collection from vectorSize and distance", async () => {
        const { fn, calls } = mockFetch([ok(true)]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const res = await q.createCollection({ collectionName: "my docs", vectorSize: 4 });
        expect(res).toBe(true);
        expect(calls[0].url).toBe(`${URL}/collections/my%20docs`);
        expect(calls[0].init.method).toBe("PUT");
        expect(JSON.parse(calls[0].init.body)).toEqual({
            vectors: { size: 4, distance: "Cosine" },
        });
    });

    it("passes named vectors and extra collection settings through", async () => {
        const { fn, calls } = mockFetch([ok(true)]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        await q.createCollection({
            collectionName: "c",
            vectors: { text: { size: 3, distance: "Dot" } },
            on_disk_payload: true,
        });
        expect(JSON.parse(calls[0].init.body)).toEqual({
            vectors: { text: { size: 3, distance: "Dot" } },
            on_disk_payload: true,
        });
    });

    it("rejects createCollection without a vector config", async () => {
        const q = new Qdrant(URL, "", { fetch: jest.fn() as any });
        await expect(q.createCollection({ collectionName: "c" })).rejects.toThrow(/vectorSize/);
    });

    it("upserts points and waits by default", async () => {
        const { fn, calls } = mockFetch([ok({ operation_id: 1, status: "completed" })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const points = [{ id: 1, vector: [0.1, 0.2], payload: { content: "hi" } }];
        const res = await q.upsertPoints({ collectionName: "c", points });
        expect(res).toEqual({ operation_id: 1, status: "completed" });
        expect(calls[0].url).toBe(`${URL}/collections/c/points?wait=true`);
        expect(calls[0].init.method).toBe("PUT");
        expect(JSON.parse(calls[0].init.body)).toEqual({ points });
    });

    it("insertVectorData stores extra args as payload and generates an id", async () => {
        const { fn, calls } = mockFetch([ok({ operation_id: 2, status: "completed" })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const res = await q.insertVectorData({
            collectionName: "c",
            embedding: [1, 2, 3],
            content: "hello",
            source: "a.pdf",
        });
        const sent = JSON.parse(calls[0].init.body).points[0];
        expect(sent.vector).toEqual([1, 2, 3]);
        expect(sent.payload).toEqual({ content: "hello", source: "a.pdf" });
        expect(typeof sent.id).toBe("string");
        expect(sent.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(res.id).toBe(sent.id);
        expect(res.status).toBe("completed");
    });

    it("searches with filter, threshold and named vector", async () => {
        const hits = [{ id: 1, version: 0, score: 0.9, payload: { content: "x" } }];
        const { fn, calls } = mockFetch([ok(hits)]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const filter = { must: [{ key: "lang", match: { value: "en" } }] };
        const res = await q.search({
            collectionName: "c",
            vector: [0.1, 0.2],
            vectorName: "text",
            limit: 3,
            filter,
            scoreThreshold: 0.5,
        });
        expect(res).toEqual(hits);
        expect(calls[0].url).toBe(`${URL}/collections/c/points/search`);
        expect(JSON.parse(calls[0].init.body)).toEqual({
            vector: { name: "text", vector: [0.1, 0.2] },
            limit: 3,
            filter,
            score_threshold: 0.5,
            with_payload: true,
            with_vector: false,
        });
    });

    it("getDataFromQuery flattens payloads and returns similarity", async () => {
        const { fn } = mockFetch([
            ok([
                { id: 7, score: 0.8, payload: { content: "a" } },
                { id: 8, score: 0.6, payload: null },
            ]),
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const rows = await q.getDataFromQuery({
            collectionName: "c",
            query_embedding: [1, 0],
            match_count: 2,
        });
        expect(rows).toEqual([
            { id: 7, similarity: 0.8, content: "a" },
            { id: 8, similarity: 0.6 },
        ]);
    });

    it("gets points by id and returns null when missing", async () => {
        const { fn, calls } = mockFetch([ok([{ id: 1, payload: { a: 1 } }]), ok([])]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        expect(await q.getDataById({ collectionName: "c", id: 1 })).toEqual({
            id: 1,
            payload: { a: 1 },
        });
        expect(await q.getDataById({ collectionName: "c", id: 2 })).toBeNull();
        expect(JSON.parse(calls[0].init.body)).toEqual({
            ids: [1],
            with_payload: true,
            with_vector: false,
        });
    });

    it("scrolls with an offset and counts with a filter", async () => {
        const { fn, calls } = mockFetch([
            ok({ points: [{ id: 3 }], next_page_offset: 4 }),
            ok({ count: 12 }),
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const page = await q.scroll({ collectionName: "c", limit: 1, offset: 3 });
        expect(page.next_page_offset).toBe(4);
        expect(JSON.parse(calls[0].init.body)).toEqual({
            limit: 1,
            offset: 3,
            with_payload: true,
            with_vector: false,
        });
        const filter = { must: [{ key: "k", match: { value: 1 } }] };
        expect(await q.count({ collectionName: "c", filter })).toBe(12);
        expect(JSON.parse(calls[1].init.body)).toEqual({ exact: true, filter });
    });

    it("updates payload and deletes by id", async () => {
        const { fn, calls } = mockFetch([ok({ status: "completed" }), ok({ status: "completed" })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        await q.updateById({ collectionName: "c", id: 5, updatedContent: { content: "new" } });
        expect(calls[0].url).toBe(`${URL}/collections/c/points/payload?wait=true`);
        expect(JSON.parse(calls[0].init.body)).toEqual({
            payload: { content: "new" },
            points: [5],
        });
        await q.deleteById({ collectionName: "c", id: 5 });
        expect(calls[1].url).toBe(`${URL}/collections/c/points/delete?wait=true`);
        expect(JSON.parse(calls[1].init.body)).toEqual({ points: [5] });
    });

    it("deletes by filter and refuses a delete with no selector", async () => {
        const { fn, calls } = mockFetch([ok({ status: "completed" })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        const filter = { must: [{ key: "source", match: { value: "a.pdf" } }] };
        await q.deletePoints({ collectionName: "c", filter, wait: false });
        expect(calls[0].url).toBe(`${URL}/collections/c/points/delete?wait=false`);
        expect(JSON.parse(calls[0].init.body)).toEqual({ filter });
        await expect(q.deletePoints({ collectionName: "c" })).rejects.toThrow(/ids or filter/);
    });

    it("creates a payload index", async () => {
        const { fn, calls } = mockFetch([ok({ status: "completed" })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        await q.createPayloadIndex({
            collectionName: "c",
            fieldName: "lang",
            fieldSchema: "keyword",
        });
        expect(calls[0].url).toBe(`${URL}/collections/c/index?wait=true`);
        expect(JSON.parse(calls[0].init.body)).toEqual({
            field_name: "lang",
            field_schema: "keyword",
        });
    });

    it("collectionExists reads the exists endpoint", async () => {
        const { fn } = mockFetch([ok({ exists: false })]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        expect(await q.collectionExists({ collectionName: "c" })).toBe(false);
    });

    it("collectionExists falls back to GET collection on old servers", async () => {
        const { fn, calls } = mockFetch([
            { status: 404, body: "" },
            {
                status: 404,
                body: { status: { error: "Not found: Collection `c` doesn't exist!" } },
            },
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any });
        expect(await q.collectionExists({ collectionName: "c" })).toBe(false);
        expect(calls[1].url).toBe(`${URL}/collections/c`);
    });

    it("throws QdrantError with Qdrant's message on 4xx, without retrying", async () => {
        const { fn } = mockFetch([
            { status: 400, body: { status: { error: "Wrong input: Vector dimension error" } } },
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any, minTimeout: 1 });
        const err: any = await q.search({ collectionName: "c", vector: [1] }).catch((e: any) => e);
        expect(err).toBeInstanceOf(QdrantError);
        expect(err.status).toBe(400);
        expect(err.message).toMatch(/Vector dimension error/);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("retries network errors and 5xx/429, then succeeds", async () => {
        const { fn } = mockFetch([
            new Error("ECONNRESET"),
            { status: 503, body: { status: { error: "busy" } } },
            { status: 429, body: "" },
            ok(true),
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any, minTimeout: 1, retries: 3 });
        expect(await q.deleteCollection({ collectionName: "c" })).toBe(true);
        expect(fn).toHaveBeenCalledTimes(4);
    });

    it("gives up after the configured retries", async () => {
        const { fn } = mockFetch([
            { status: 502, body: "" },
            { status: 502, body: "" },
        ]);
        const q = new Qdrant(URL, "", { fetch: fn as any, minTimeout: 1, retries: 1 });
        await expect(q.getCollection({ collectionName: "c" })).rejects.toMatchObject({
            status: 502,
        });
        expect(fn).toHaveBeenCalledTimes(2);
    });
});
