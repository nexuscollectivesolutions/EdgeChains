import {
    ComprehendClient,
    DetectPiiEntitiesCommand,
    type ComprehendClientConfig,
    type LanguageCode,
} from "@aws-sdk/client-comprehend";
import { from, type Observable, type OperatorFunction } from "rxjs";
import { concatMap } from "rxjs/operators";

/** A PII entity found by Amazon Comprehend, with offsets into the full input text. */
export interface PiiEntity {
    /** e.g. NAME, EMAIL, PHONE, ADDRESS, SSN, CREDIT_DEBIT_NUMBER, ... */
    type: string;
    score: number;
    /** Start offset in Unicode code points (as Comprehend reports them). */
    beginOffset: number;
    /** End offset (exclusive) in Unicode code points. */
    endOffset: number;
    /** The matched text. */
    text: string;
}

export interface RedactionResult {
    redactedText: string;
    entities: PiiEntity[];
}

/** How a detected entity is replaced. */
export type RedactionMode =
    /** "[NAME]", "[EMAIL]", ... (default) */
    | "type"
    /** "*****", same length as the original */
    | "mask"
    /** A fixed string, see `replacement` */
    | "replace";

/** Minimal shape of the Comprehend client the redactor needs; lets tests inject a fake. */
export interface ComprehendLikeClient {
    send(command: DetectPiiEntitiesCommand): Promise<{ Entities?: any[] }>;
}

export interface ComprehendRedactorOptions {
    /** AWS region, e.g. "us-east-1". Falls back to AWS_REGION / the default AWS config chain. */
    region?: string;
    /** AWS credentials. Falls back to the default AWS credential chain (env, profile, role). */
    credentials?: ComprehendClientConfig["credentials"];
    /** Extra ComprehendClient settings, e.g. a custom `endpoint` (VPC endpoint, LocalStack). */
    clientConfig?: ComprehendClientConfig;
    /** Use an existing client instead of creating one. */
    client?: ComprehendLikeClient;
    /** Language of the text. Comprehend PII detection supports "en" and "es". Default "en". */
    languageCode?: LanguageCode | string;
    /** Only redact these entity types (e.g. ["EMAIL", "PHONE"]). Default: every type. */
    entityTypes?: string[];
    /** Ignore entities scored below this confidence (0-1). Default 0.5. */
    minScore?: number;
    /** Replacement style. Default "type". */
    mode?: RedactionMode;
    /** Mask character for mode "mask". Default "*". */
    maskCharacter?: string;
    /** Replacement for mode "replace": a string, or a function of the entity. Default "[REDACTED]". */
    replacement?: string | ((entity: PiiEntity) => string);
    /**
     * Largest chunk sent to Comprehend, in UTF-8 bytes. DetectPiiEntities accepts up to
     * 100 KB per request; longer text is split on whitespace and the offsets are stitched back.
     */
    maxChunkBytes?: number;
}

/** Anything with a prompt and/or chat messages, e.g. OpenAI.chat() options. */
export interface PromptLike {
    prompt?: string;
    messages?: { content?: string | null; [key: string]: any }[];
    [key: string]: any;
}

const DEFAULT_MAX_CHUNK_BYTES = 100_000;

/**
 * Detects and redacts personally identifiable information (PII) with Amazon Comprehend's
 * DetectPiiEntities API, so prompts can be scrubbed before they are sent to an LLM endpoint.
 *
 * ```ts
 * const redactor = new ComprehendRedactor({ region: "us-east-1" });
 * const { redactedText } = await redactor.redact("Call John Doe at 555-0100");
 * // "Call [NAME] at [PHONE]"
 * ```
 */
export class ComprehendRedactor {
    private client: ComprehendLikeClient;
    private languageCode: string;
    private entityTypes?: Set<string>;
    private minScore: number;
    private mode: RedactionMode;
    private maskCharacter: string;
    private replacement: string | ((entity: PiiEntity) => string);
    private maxChunkBytes: number;

    constructor(options: ComprehendRedactorOptions = {}) {
        this.client =
            options.client ??
            new ComprehendClient({
                ...options.clientConfig,
                region:
                    options.region ||
                    options.clientConfig?.region ||
                    process.env.AWS_REGION ||
                    process.env.AWS_DEFAULT_REGION,
                credentials: options.credentials ?? options.clientConfig?.credentials,
            });
        this.languageCode = options.languageCode ?? "en";
        this.entityTypes = options.entityTypes
            ? new Set(options.entityTypes.map((t) => t.toUpperCase()))
            : undefined;
        this.minScore = options.minScore ?? 0.5;
        this.mode = options.mode ?? "type";
        this.maskCharacter = options.maskCharacter ?? "*";
        this.replacement = options.replacement ?? "[REDACTED]";
        this.maxChunkBytes = options.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES;
        if (this.maxChunkBytes < 16) throw new Error("maxChunkBytes must be at least 16");
    }

    /** Find PII entities in `text` (after the entityTypes / minScore filters). */
    async detect(text: string): Promise<PiiEntity[]> {
        if (!text || !text.trim()) return [];
        const codePoints = Array.from(text);
        const entities: PiiEntity[] = [];

        for (const chunk of chunkByBytes(codePoints, this.maxChunkBytes)) {
            const chunkText = codePoints.slice(chunk.start, chunk.end).join("");
            if (!chunkText.trim()) continue;
            const res = await this.client.send(
                new DetectPiiEntitiesCommand({
                    Text: chunkText,
                    LanguageCode: this.languageCode as LanguageCode,
                })
            );
            for (const e of res.Entities ?? []) {
                if (e.BeginOffset === undefined || e.EndOffset === undefined || !e.Type) continue;
                const score = e.Score ?? 0;
                if (score < this.minScore) continue;
                if (this.entityTypes && !this.entityTypes.has(String(e.Type))) continue;
                const beginOffset = chunk.start + e.BeginOffset;
                const endOffset = chunk.start + e.EndOffset;
                entities.push({
                    type: String(e.Type),
                    score,
                    beginOffset,
                    endOffset,
                    text: codePoints.slice(beginOffset, endOffset).join(""),
                });
            }
        }
        return entities.sort((a, b) => a.beginOffset - b.beginOffset);
    }

    /** Redact PII in `text`, returning the new text and what was removed. */
    async redact(text: string): Promise<RedactionResult> {
        const entities = await this.detect(text);
        return { redactedText: this.applyRedactions(text, entities), entities };
    }

    /** Redact PII in `text` and return only the redacted string. */
    async redactText(text: string): Promise<string> {
        return (await this.redact(text)).redactedText;
    }

    /**
     * Redact the `prompt` and every string `messages[].content` of an endpoint's options,
     * returning a copy (the input is not modified). Other fields pass through unchanged.
     */
    async redactPrompt<T extends PromptLike | string>(input: T): Promise<T> {
        if (typeof input === "string") return (await this.redactText(input)) as T;
        const out: PromptLike = { ...input };
        if (typeof out.prompt === "string") out.prompt = await this.redactText(out.prompt);
        if (Array.isArray(out.messages)) {
            out.messages = await Promise.all(
                out.messages.map(async (m) =>
                    typeof m?.content === "string"
                        ? { ...m, content: await this.redactText(m.content) }
                        : m
                )
            );
        }
        return out as T;
    }

    /** Replace the given entities in `text`. Overlapping entities are merged. */
    applyRedactions(text: string, entities: PiiEntity[]): string {
        if (!entities.length) return text;
        const codePoints = Array.from(text);
        const sorted = [...entities].sort((a, b) => a.beginOffset - b.beginOffset);
        let result = "";
        let cursor = 0;
        for (const entity of sorted) {
            if (entity.endOffset <= cursor) continue; // fully inside a previous entity
            const start = Math.max(entity.beginOffset, cursor);
            result += codePoints.slice(cursor, start).join("");
            result += this.replacementFor(entity, entity.endOffset - start);
            cursor = entity.endOffset;
        }
        return result + codePoints.slice(cursor).join("");
    }

    private replacementFor(entity: PiiEntity, length: number): string {
        switch (this.mode) {
            case "mask":
                return this.maskCharacter.repeat(Math.max(length, 0));
            case "replace":
                return typeof this.replacement === "function"
                    ? this.replacement(entity)
                    : this.replacement;
            case "type":
            default:
                return `[${entity.type}]`;
        }
    }
}

/**
 * Wrap an endpoint call so its prompt is redacted first. Works with any function whose first
 * argument is a prompt string or an options object with `prompt` / `messages`, such as
 * `OpenAI.chat`, `GeminiAI.chat` or `LlamaAI.chat`.
 *
 * ```ts
 * const safeChat = withPiiRedaction(redactor, (o) => openai.chat(o));
 * await safeChat({ prompt: "My email is jane@example.com, summarise my order" });
 * ```
 */
export function withPiiRedaction<A extends PromptLike | string, R, Rest extends any[]>(
    redactor: ComprehendRedactor,
    endpoint: (input: A, ...rest: Rest) => Promise<R> | R
): (input: A, ...rest: Rest) => Promise<R> {
    return async (input: A, ...rest: Rest) => endpoint(await redactor.redactPrompt(input), ...rest);
}

/**
 * RxJS operator that redacts each prompt (string or `{ prompt, messages }`) flowing through an
 * observable chain, so it can sit in front of any endpoint call:
 *
 * ```ts
 * of({ prompt }).pipe(
 *     redactPii(redactor),
 *     concatMap((options) => openai.chat(options))
 * ).subscribe(console.log);
 * ```
 */
export function redactPii<T extends PromptLike | string>(
    redactor: ComprehendRedactor
): OperatorFunction<T, T> {
    return (source: Observable<T>) =>
        source.pipe(concatMap((input) => from(redactor.redactPrompt(input))));
}

/**
 * Split code points into chunks whose UTF-8 size stays under `maxBytes`, preferring to cut
 * after whitespace so an entity is not split across two requests.
 */
export function chunkByBytes(
    codePoints: string[],
    maxBytes: number
): { start: number; end: number }[] {
    const chunks: { start: number; end: number }[] = [];
    let start = 0;
    while (start < codePoints.length) {
        let bytes = 0;
        let end = start;
        let lastBreak = -1;
        while (end < codePoints.length) {
            const size = utf8Length(codePoints[end]);
            if (bytes + size > maxBytes) break;
            bytes += size;
            if (/\s/.test(codePoints[end])) lastBreak = end + 1;
            end++;
        }
        if (end < codePoints.length && lastBreak > start) end = lastBreak;
        if (end === start) end = start + 1; // a single code point is always < 16 bytes
        chunks.push({ start, end });
        start = end;
    }
    return chunks;
}

function utf8Length(codePoint: string): number {
    const cp = codePoint.codePointAt(0) ?? 0;
    if (cp < 0x80) return 1;
    if (cp < 0x800) return 2;
    if (cp < 0x10000) return 3;
    return 4;
}
