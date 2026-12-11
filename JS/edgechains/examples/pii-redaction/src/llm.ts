import { OpenAI } from "@arakoodev/edgechains.js/ai";

export const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);

/** The LLM endpoint. Without an OpenAI key it echoes the prompt it would have sent. */
export async function chat(options: { prompt: string }): Promise<{ content: string }> {
    if (!hasOpenAI) {
        return { content: `(no OPENAI_API_KEY set; prompt sent would be) ${options.prompt}` };
    }
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    return openai.chat({ prompt: options.prompt, max_tokens: 200 });
}
