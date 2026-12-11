import "dotenv/config";
import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
import { redactor } from "./redactor.js";
import { chat } from "./llm.js";

const server = new ArakooServer();
const app = server.createApp();

// GET /redact?text=...  -> what Comprehend found and the redacted text
app.get("/redact", async (c: any) => {
    const text = c.req.query("text");
    if (!text) return c.json({ error: "text is required" }, 400);
    return c.json(await redactor.redact(text));
});

// GET /chat?question=...  -> the question is redacted before it reaches the LLM
app.get("/chat", async (c: any) => {
    const question = c.req.query("question");
    if (!question) return c.json({ error: "question is required" }, 400);
    // One Comprehend call: redact, then send only the redacted prompt to the LLM.
    const redactedPrompt = await redactor.redactText(question);
    const answer = await chat({ prompt: redactedPrompt });
    return c.json({ redactedPrompt, answer: answer.content });
});

server.listen(Number(process.env.PORT) || 3000);
