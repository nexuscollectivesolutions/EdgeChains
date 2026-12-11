import "dotenv/config";
import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
import { qdrant, collectionName } from "./qdrant.js";
import { embed } from "./embeddings.js";

const server = new ArakooServer();
const app = server.createApp();

// GET /search?question=...&limit=3&topic=qdrant
app.get("/search", async (c: any) => {
    const question = c.req.query("question");
    if (!question) return c.json({ error: "question is required" }, 400);
    const limit = Number(c.req.query("limit") || 3);
    const topic = c.req.query("topic");

    const [vector] = await embed([question]);
    const results = await qdrant.getDataFromQuery({
        collectionName,
        query_embedding: vector,
        match_count: limit,
        filter: topic ? { must: [{ key: "topic", match: { value: topic } }] } : undefined,
    });
    return c.json({ question, results });
});

server.listen(Number(process.env.PORT) || 3000);
