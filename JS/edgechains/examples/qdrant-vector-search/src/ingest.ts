import "dotenv/config";
import { qdrant, collectionName } from "./qdrant.js";
import { embed, embeddingSize, usingOpenAI } from "./embeddings.js";

const documents = [
    {
        content:
            "EdgeChains is a framework for building generative AI applications with Jsonnet prompts.",
        topic: "edgechains",
    },
    {
        content: "Qdrant is a vector similarity search engine with a REST and gRPC API.",
        topic: "qdrant",
    },
    {
        content: "Supabase offers Postgres with the pgvector extension for storing embeddings.",
        topic: "supabase",
    },
    {
        content: "HyDE generates a hypothetical answer first and searches with its embedding.",
        topic: "retrieval",
    },
    {
        content: "Payload filters in Qdrant narrow a vector search to points with matching fields.",
        topic: "qdrant",
    },
    {
        content: "Cosine distance compares the angle between two embedding vectors.",
        topic: "retrieval",
    },
];

async function main() {
    console.log(
        `Embeddings: ${usingOpenAI ? "OpenAI" : "offline hashing"} (${embeddingSize} dims)`
    );

    if (await qdrant.collectionExists({ collectionName })) {
        console.log(`Collection "${collectionName}" exists, recreating it`);
        await qdrant.deleteCollection({ collectionName });
    }
    await qdrant.createCollection({
        collectionName,
        vectorSize: embeddingSize,
        distance: "Cosine",
    });
    await qdrant.createPayloadIndex({ collectionName, fieldName: "topic", fieldSchema: "keyword" });

    const vectors = await embed(documents.map((d) => d.content));
    await qdrant.upsertPoints({
        collectionName,
        points: documents.map((doc, i) => ({ id: i + 1, vector: vectors[i], payload: doc })),
    });

    console.log(
        `Inserted ${await qdrant.count({ collectionName })} documents into "${collectionName}"`
    );
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
