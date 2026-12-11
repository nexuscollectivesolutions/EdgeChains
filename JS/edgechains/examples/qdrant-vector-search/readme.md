# Qdrant vector search with EdgeChains

This example stores documents in a [Qdrant](https://qdrant.tech/) collection and serves a
semantic search endpoint, using the `Qdrant` class from `@arakoodev/edgechains.js/vector-db`.
The class calls Qdrant's REST API directly with `fetch`; no Qdrant package is installed.

## Setup

1. Start Qdrant locally (or create a free cluster on [Qdrant Cloud](https://cloud.qdrant.io/)):

    ```bash
    docker run -p 6333:6333 qdrant/qdrant
    ```

2. Build the SDK, then install this example (it links the SDK from `../../arakoodev`):

    ```bash
    cd JS/edgechains/arakoodev && npm install && npm run build
    cd ../examples/qdrant-vector-search && npm install
    ```

3. Copy `.env.example` to `.env` and adjust it. `QDRANT_API_KEY` is only needed for Qdrant Cloud.
   Set `OPENAI_API_KEY` to use OpenAI embeddings; without it the example uses a small
   offline embedding so it runs with no keys at all.

## Usage

```bash
npm run ingest   # creates the collection, a payload index, and inserts the sample documents
npm run start    # serves http://localhost:3000
```

```bash
curl "http://localhost:3000/search?question=what%20is%20qdrant&limit=2"
curl "http://localhost:3000/search?question=vector%20search&topic=retrieval"
```

## Using the client

```ts
import { Qdrant } from "@arakoodev/edgechains.js/vector-db";

const qdrant = new Qdrant("http://localhost:6333", process.env.QDRANT_API_KEY);

await qdrant.createCollection({ collectionName: "docs", vectorSize: 1536, distance: "Cosine" });
await qdrant.insertVectorData({ collectionName: "docs", embedding, content: "hello" });
const hits = await qdrant.search({ collectionName: "docs", vector: queryEmbedding, limit: 5 });
// Same row shape as Supabase's match_documents: [{ id, similarity, content, ... }]
const rows = await qdrant.getDataFromQuery({
    collectionName: "docs",
    query_embedding,
    match_count: 3,
});
```

Other methods: `getCollection`, `listCollections`, `collectionExists`, `deleteCollection`,
`createPayloadIndex`, `upsertPoints`, `getPoints`, `getDataById`, `scroll`, `count`,
`setPayload`, `updateById`, `deletePoints`, `deleteById`. Network errors, 429 and 5xx
responses are retried with exponential backoff; other errors throw a `QdrantError` carrying
the HTTP status and Qdrant's error message.
