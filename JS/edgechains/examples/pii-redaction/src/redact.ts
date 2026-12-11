import { of } from "rxjs";
import { concatMap } from "rxjs/operators";
import { redactPii, withPiiRedaction } from "@arakoodev/edgechains.js/comprehend";
import { redactor } from "./redactor.js";
import { chat } from "./llm.js";

const prompt =
    process.argv.slice(2).join(" ") ||
    "Hi, I'm Jane Roe. My card 4111 1111 1111 1111 was charged twice; email me at jane.roe@example.com or call 206-555-0182.";

async function main() {
    // 1. Redact a string and see what was found.
    const { redactedText, entities } = await redactor.redact(prompt);
    console.log("Original :", prompt);
    console.log("Redacted :", redactedText);
    console.table(entities.map((e) => ({ type: e.type, score: e.score.toFixed(3), text: e.text })));

    // 2. Chain it in front of an endpoint as a function...
    const safeChat = withPiiRedaction(redactor, chat);
    console.log("withPiiRedaction ->", (await safeChat({ prompt })).content);

    // 3. ...or as an observable operator.
    of({ prompt })
        .pipe(
            redactPii(redactor),
            concatMap((options) => chat(options))
        )
        .subscribe({
            next: (res) => console.log("redactPii (rxjs) ->", res.content),
            error: (err) => {
                console.error(err);
                process.exitCode = 1;
            },
        });
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
