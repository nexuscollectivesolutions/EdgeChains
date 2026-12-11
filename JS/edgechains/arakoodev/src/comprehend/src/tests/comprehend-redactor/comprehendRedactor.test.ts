/**
 * @jest-environment node
 */
import { firstValueFrom, of } from "rxjs";
import { concatMap, toArray } from "rxjs/operators";
import {
    ComprehendRedactor,
    chunkByBytes,
    redactPii,
    withPiiRedaction,
} from "../../../../../dist/comprehend/src/lib/comprehend-redactor/comprehendRedactor.js";

/**
 * A fake Comprehend client: finds emails, phone numbers and a few names with regexes and
 * answers in DetectPiiEntities' shape, with offsets in code points like the real service.
 */
function fakeComprehend(scores: Record<string, number> = {}) {
    const requests: { Text: string; LanguageCode: string }[] = [];
    const patterns: [string, RegExp][] = [
        ["EMAIL", /[\p{L}\d.+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu],
        ["PHONE", /\b\d{3}-\d{3}-\d{4}\b/gu],
        ["NAME", /\b(John Doe|Jane Roe|José Núñez)\b/gu],
    ];
    const client = {
        send: jest.fn(async (command: any) => {
            const { Text, LanguageCode } = command.input;
            requests.push({ Text, LanguageCode });
            const Entities: any[] = [];
            for (const [Type, re] of patterns) {
                for (const m of Text.matchAll(re)) {
                    const begin = Array.from(Text.slice(0, m.index)).length;
                    Entities.push({
                        Type,
                        Score: scores[Type] ?? 0.99,
                        BeginOffset: begin,
                        EndOffset: begin + Array.from(m[0]).length,
                    });
                }
            }
            return { Entities };
        }),
    };
    return { client, requests };
}

describe("ComprehendRedactor", () => {
    it("replaces entities with their type by default", async () => {
        const { client, requests } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const res = await redactor.redact("Call John Doe at 555-123-4567 or john@example.com.");
        expect(res.redactedText).toBe("Call [NAME] at [PHONE] or [EMAIL].");
        expect(res.entities.map((e: any) => [e.type, e.text])).toEqual([
            ["NAME", "John Doe"],
            ["PHONE", "555-123-4567"],
            ["EMAIL", "john@example.com"],
        ]);
        expect(requests).toEqual([
            { Text: "Call John Doe at 555-123-4567 or john@example.com.", LanguageCode: "en" },
        ]);
    });

    it("masks with a character of the same length", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client, mode: "mask", maskCharacter: "#" });
        expect(await redactor.redactText("Phone: 555-123-4567")).toBe("Phone: ############");
    });

    it("supports a fixed or computed replacement", async () => {
        const { client } = fakeComprehend();
        const fixed = new ComprehendRedactor({ client, mode: "replace" });
        expect(await fixed.redactText("mail jane@x.io")).toBe("mail [REDACTED]");
        const fn = new ComprehendRedactor({
            client,
            mode: "replace",
            replacement: (e: any) => `<${e.type.toLowerCase()}>`,
        });
        expect(await fn.redactText("mail jane@x.io")).toBe("mail <email>");
    });

    it("only redacts the requested entity types", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client, entityTypes: ["email"] });
        expect(await redactor.redactText("John Doe, john@example.com")).toBe("John Doe, [EMAIL]");
    });

    it("drops entities below minScore", async () => {
        const { client } = fakeComprehend({ NAME: 0.3 });
        const redactor = new ComprehendRedactor({ client, minScore: 0.5 });
        expect(await redactor.redactText("John Doe, 555-123-4567")).toBe("John Doe, [PHONE]");
        const loose = new ComprehendRedactor({ client, minScore: 0 });
        expect(await loose.redactText("John Doe, 555-123-4567")).toBe("[NAME], [PHONE]");
    });

    it("keeps offsets right with multi-byte characters and emoji", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const res = await redactor.redact("😀 José Núñez — josé@exämple.com 👋");
        expect(res.redactedText).toBe("😀 [NAME] — [EMAIL] 👋");
        expect(res.entities[0].text).toBe("José Núñez");
    });

    it("splits long text into chunks and maps offsets back", async () => {
        const { client, requests } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client, maxChunkBytes: 40 });
        const text =
            "first line mentions John Doe here. then a@b.co and finally 555-123-4567 at the end.";
        const res = await redactor.redact(text);
        expect(requests.length).toBeGreaterThan(1);
        for (const r of requests) expect(Buffer.byteLength(r.Text, "utf8")).toBeLessThanOrEqual(40);
        expect(requests.map((r) => r.Text).join("")).toBe(text);
        expect(res.redactedText).toBe(
            "first line mentions [NAME] here. then [EMAIL] and finally [PHONE] at the end."
        );
    });

    it("merges overlapping entities", () => {
        const redactor = new ComprehendRedactor({ client: { send: jest.fn() } as any });
        const text = "id 123456789 end";
        const out = redactor.applyRedactions(text, [
            { type: "SSN", score: 1, beginOffset: 3, endOffset: 12, text: "123456789" },
            {
                type: "BANK_ACCOUNT_NUMBER",
                score: 1,
                beginOffset: 6,
                endOffset: 12,
                text: "456789",
            },
        ]);
        expect(out).toBe("id [SSN] end");
    });

    it("does not call Comprehend for empty text", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        expect(await redactor.redact("   ")).toEqual({ redactedText: "   ", entities: [] });
        expect(client.send).not.toHaveBeenCalled();
    });

    it("passes the language code", async () => {
        const { client, requests } = fakeComprehend();
        await new ComprehendRedactor({ client, languageCode: "es" }).redactText("hola");
        expect(requests[0].LanguageCode).toBe("es");
    });

    it("redacts prompt and messages without mutating the input", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const input = {
            model: "gpt-3.5-turbo",
            prompt: "I am John Doe",
            messages: [
                { role: "system", content: "be brief" },
                { role: "user", content: "email me at jd@example.com" },
                { role: "tool", content: null },
            ],
        };
        const out = await redactor.redactPrompt(input);
        expect(out).toEqual({
            model: "gpt-3.5-turbo",
            prompt: "I am [NAME]",
            messages: [
                { role: "system", content: "be brief" },
                { role: "user", content: "email me at [EMAIL]" },
                { role: "tool", content: null },
            ],
        });
        expect(input.prompt).toBe("I am John Doe");
        expect(input.messages[1].content).toBe("email me at jd@example.com");
    });

    it("rejects a too-small chunk size", () => {
        expect(() => new ComprehendRedactor({ client: {} as any, maxChunkBytes: 4 })).toThrow();
    });

    it("propagates Comprehend errors", async () => {
        const client = { send: jest.fn().mockRejectedValue(new Error("AccessDenied")) };
        const redactor = new ComprehendRedactor({ client });
        await expect(redactor.redactText("John Doe")).rejects.toThrow("AccessDenied");
    });
});

describe("chaining with endpoints", () => {
    it("withPiiRedaction redacts before calling the endpoint", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const endpoint = jest.fn(async (options: any) => ({ content: "ok:" + options.prompt }));
        const safeChat = withPiiRedaction(redactor, endpoint);
        const res = await safeChat({ prompt: "Summarise the ticket from jane@example.com" });
        expect(endpoint).toHaveBeenCalledWith({ prompt: "Summarise the ticket from [EMAIL]" });
        expect(res).toEqual({ content: "ok:Summarise the ticket from [EMAIL]" });
    });

    it("withPiiRedaction works with plain string endpoints and extra args", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const endpoint = jest.fn(async (prompt: string, n: number) => `${prompt}|${n}`);
        const safe = withPiiRedaction(redactor, endpoint);
        expect(await safe("call 555-123-4567", 2)).toBe("call [PHONE]|2");
    });

    it("redactPii is an observable operator in front of an endpoint", async () => {
        const { client } = fakeComprehend();
        const redactor = new ComprehendRedactor({ client });
        const endpoint = jest.fn(async (options: any) => ({
            content: "answer to: " + options.prompt,
        }));
        const results = await firstValueFrom(
            of({ prompt: "John Doe asks" }, { prompt: "mail a@b.co" }).pipe(
                redactPii(redactor),
                concatMap((options: any) => endpoint(options)),
                toArray()
            )
        );
        expect(results).toEqual([
            { content: "answer to: [NAME] asks" },
            { content: "answer to: mail [EMAIL]" },
        ]);
    });
});

describe("chunkByBytes", () => {
    it("covers the input exactly and respects the byte limit", () => {
        const cps = Array.from("ab cd ef gh ij kl mn op qr st uv wx yz é😀");
        const chunks = chunkByBytes(cps, 16);
        expect(chunks[0].start).toBe(0);
        expect(chunks[chunks.length - 1].end).toBe(cps.length);
        for (let i = 1; i < chunks.length; i++) expect(chunks[i].start).toBe(chunks[i - 1].end);
        for (const c of chunks) {
            expect(
                Buffer.byteLength(cps.slice(c.start, c.end).join(""), "utf8")
            ).toBeLessThanOrEqual(16);
        }
    });

    it("splits words that are longer than the limit", () => {
        const cps = Array.from("x".repeat(40));
        expect(chunkByBytes(cps, 16)).toEqual([
            { start: 0, end: 16 },
            { start: 16, end: 32 },
            { start: 32, end: 40 },
        ]);
    });
});

describe("real ComprehendClient over HTTP", () => {
    // A local stand-in for the Comprehend endpoint, so the actual AWS SDK request path
    // (JSON 1.1 protocol, X-Amz-Target, SigV4 signing) is exercised without AWS.
    const http = require("http");
    let server: any;
    let endpoint: string;
    const seen: { target: string; auth: string; body: any }[] = [];

    beforeAll(async () => {
        server = http.createServer((req: any, res: any) => {
            let raw = "";
            req.on("data", (c: any) => (raw += c));
            req.on("end", () => {
                const body = JSON.parse(raw);
                seen.push({
                    target: req.headers["x-amz-target"],
                    auth: req.headers["authorization"] || "",
                    body,
                });
                const i = body.Text.indexOf("jane@example.com");
                res.setHeader("Content-Type", "application/x-amz-json-1.1");
                res.end(
                    JSON.stringify({
                        Entities:
                            i < 0
                                ? []
                                : [
                                      {
                                          Type: "EMAIL",
                                          Score: 0.999,
                                          BeginOffset: i,
                                          EndOffset: i + 16,
                                      },
                                  ],
                    })
                );
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        endpoint = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => new Promise((resolve) => server.close(resolve)));

    it("sends a signed DetectPiiEntities request and redacts the answer", async () => {
        const redactor = new ComprehendRedactor({
            region: "us-east-1",
            credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "test-secret" },
            clientConfig: { endpoint },
        });
        expect(await redactor.redactText("contact jane@example.com today")).toBe(
            "contact [EMAIL] today"
        );
        expect(seen).toHaveLength(1);
        expect(seen[0].target).toBe("Comprehend_20171127.DetectPiiEntities");
        expect(seen[0].auth).toMatch(
            /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/comprehend\//
        );
        expect(seen[0].body).toEqual({
            Text: "contact jane@example.com today",
            LanguageCode: "en",
        });
    });
});
