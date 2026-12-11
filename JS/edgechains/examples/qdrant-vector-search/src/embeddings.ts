import { OpenAI } from "@arakoodev/edgechains.js/ai";

const OPENAI_MODEL = "text-embedding-3-small";
const OPENAI_DIMENSIONS = 1536;
const LOCAL_DIMENSIONS = 256;

export const usingOpenAI = Boolean(process.env.OPENAI_API_KEY);
export const embeddingSize = usingOpenAI ? OPENAI_DIMENSIONS : LOCAL_DIMENSIONS;

/**
 * Embeds a batch of texts. Uses OpenAI when OPENAI_API_KEY is set; otherwise a
 * deterministic bag-of-words hashing embedding (good enough to demo keyword-level
 * similarity offline, not a substitute for a real embedding model).
 */
export async function embed(texts: string[]): Promise<number[][]> {
    if (usingOpenAI) {
        const llm = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });
        const data = await llm.generateEmbeddings({ input: texts, model: OPENAI_MODEL });
        if (!Array.isArray(data)) throw new Error("OpenAI embeddings request failed");
        return data.map((d: any) => d.embedding as number[]);
    }
    return texts.map(localEmbedding);
}

function localEmbedding(text: string): number[] {
    const v = new Array(LOCAL_DIMENSIONS).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const w of words) {
        let h = 2166136261;
        for (let i = 0; i < w.length; i++) {
            h ^= w.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        v[Math.abs(h) % LOCAL_DIMENSIONS] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
}
