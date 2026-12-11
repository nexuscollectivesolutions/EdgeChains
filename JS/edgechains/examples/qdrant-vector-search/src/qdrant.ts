import "dotenv/config";
import { Qdrant } from "@arakoodev/edgechains.js/vector-db";

export const collectionName = process.env.QDRANT_COLLECTION || "edgechains_docs";

// Reads QDRANT_URL / QDRANT_API_KEY from the environment when not passed.
export const qdrant = new Qdrant(process.env.QDRANT_URL, process.env.QDRANT_API_KEY);
