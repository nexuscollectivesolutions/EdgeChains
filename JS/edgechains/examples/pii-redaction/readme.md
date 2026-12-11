# PII redaction with Amazon Comprehend

Shows `ComprehendRedactor` from `@arakoodev/edgechains.js/comprehend`. It finds personal data
(names, emails, phone numbers, card numbers, addresses, SSNs and more) with Amazon Comprehend's
[DetectPiiEntities](https://docs.aws.amazon.com/comprehend/latest/APIReference/API_DetectPiiEntities.html)
and replaces it before the prompt is sent to an LLM endpoint.

## Setup

1. Build the SDK, then install this example (it links the SDK from `../../arakoodev`):

    ```bash
    cd JS/edgechains/arakoodev && npm install && npm run build
    cd ../examples/pii-redaction && npm install
    ```

2. Copy `.env.example` to `.env`. Fill in AWS credentials allowed to call
   `comprehend:DetectPiiEntities` (any AWS credential source works: env vars, `~/.aws` profile, IAM role).
   `OPENAI_API_KEY` is optional; without it the example prints the prompt it would send.

## Usage

```bash
npm run redact                                   # sample prompt
npm run redact -- "I'm John Smith, my SSN is 123-45-6789"
npm run start                                    # http://localhost:3000
curl "http://localhost:3000/redact?text=email%20me%20at%20jane@example.com"
curl "http://localhost:3000/chat?question=I%20am%20Jane%20Roe,%20what%20is%20a%20good%20password%20manager?"
```

## Using it in your chain

```ts
import {
    ComprehendRedactor,
    withPiiRedaction,
    redactPii,
} from "@arakoodev/edgechains.js/comprehend";
import { OpenAI } from "@arakoodev/edgechains.js/ai";

const redactor = new ComprehendRedactor({ region: "us-east-1" });
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// As a function wrapper: prompt and messages[].content are redacted first
const safeChat = withPiiRedaction(redactor, (o) => openai.chat(o));
await safeChat({ prompt: "My email is jane@example.com" }); // OpenAI sees "My email is [EMAIL]"

// As an observable operator
of({ prompt })
    .pipe(
        redactPii(redactor),
        concatMap((o) => openai.chat(o))
    )
    .subscribe(console.log);
```

Options: `entityTypes` (only redact some types), `minScore` (default 0.5), `mode`
(`"type"` → `[EMAIL]`, `"mask"` → `*****`, `"replace"` with a string or function),
`languageCode` (`"en"` or `"es"`). Text over Comprehend's 100 KB request limit is split on
whitespace and the offsets are stitched back automatically.
