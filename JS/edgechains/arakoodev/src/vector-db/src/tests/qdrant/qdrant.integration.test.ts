/**
 * @jest-environment node
 */
/**
 * Runs against a real Qdrant server. Skipped unless QDRANT_TEST_URL is set, e.g.
 *   docker run -p 6333:6333 qdrant/qdrant
 *   QDRANT_TEST_URL=http://localhost:6333 npx jest src/vector-db/src/tests/qdrant
 */
import { Qdrant } from "../../../../../dist/vector-db/src/lib/qdrant/qdrant.js";

const TEST_URL = process.env.QDRANT_TEST_URL;
const d = TEST_URL ? describe : describe.skip;

d("Qdrant client against a live server", () => {
    // Runs in the node environment (see docblock) so Node 18+'s global fetch is used.
    const q = new Qdrant(TEST_URL, process.env.QDRANT_TEST_API_KEY);
    const collectionName = `edgechains_test_${Date.now()}`;

    afterAll(async () => {
        await q.deleteCollection({ collectionName }).catch(() => undefined);
    });

    it("runs a full create / upsert / search / update / delete cycle", async () => {
        expect(await q.collectionExists({ collectionName })).toBe(false);
        expect(
            await q.createCollection({ collectionName, vectorSize: 3, distance: "Cosine" })
        ).toBe(true);
        expect(await q.collectionExists({ collectionName })).toBe(true);
        expect(await q.listCollections()).toContain(collectionName);
        await q.createPayloadIndex({ collectionName, fieldName: "lang", fieldSchema: "keyword" });

        await q.upsertPoints({
            collectionName,
            points: [
                { id: 1, vector: [1, 0, 0], payload: { content: "apples", lang: "en" } },
                { id: 2, vector: [0, 1, 0], payload: { content: "bananas", lang: "en" } },
                { id: 3, vector: [0, 0, 1], payload: { content: "kirschen", lang: "de" } },
            ],
        });
        const inserted = await q.insertVectorData({
            collectionName,
            embedding: [0.9, 0.1, 0],
            content: "apple pie",
            lang: "en",
        });
        expect(typeof inserted.id).toBe("string");
        expect(await q.count({ collectionName })).toBe(4);

        const hits = await q.search({ collectionName, vector: [1, 0, 0], limit: 2 });
        expect(hits.map((h) => h.payload?.content)).toEqual(["apples", "apple pie"]);

        const filtered = await q.search({
            collectionName,
            vector: [1, 0, 0],
            limit: 5,
            filter: { must: [{ key: "lang", match: { value: "de" } }] },
        });
        expect(filtered.map((h) => h.id)).toEqual([3]);

        const rows = await q.getDataFromQuery({
            collectionName,
            query_embedding: [0, 1, 0],
            match_count: 1,
            similarity_threshold: 0.5,
        });
        expect(rows).toEqual([
            { id: 2, similarity: expect.any(Number), content: "bananas", lang: "en" },
        ]);

        await q.updateById({ collectionName, id: 2, updatedContent: { content: "plantains" } });
        expect((await q.getDataById({ collectionName, id: 2 }))?.payload?.content).toBe(
            "plantains"
        );

        const page1 = await q.scroll({ collectionName, limit: 2 });
        expect(page1.points).toHaveLength(2);
        expect(page1.next_page_offset).not.toBeNull();

        await q.deleteById({ collectionName, id: 1 });
        await q.deletePoints({
            collectionName,
            filter: { must: [{ key: "lang", match: { value: "de" } }] },
        });
        expect(await q.count({ collectionName })).toBe(2);
        expect(await q.getDataById({ collectionName, id: 1 })).toBeNull();

        expect(await q.deleteCollection({ collectionName })).toBe(true);
        expect(await q.collectionExists({ collectionName })).toBe(false);
    });
});
