import "dotenv/config";
import { ComprehendRedactor } from "@arakoodev/edgechains.js/comprehend";

// Uses the default AWS credential chain (env vars, ~/.aws profile, or an IAM role).
export const redactor = new ComprehendRedactor({
    region: process.env.AWS_REGION || "us-east-1",
    minScore: 0.5,
    // Optional custom endpoint (VPC endpoint or LocalStack).
    clientConfig: process.env.COMPREHEND_ENDPOINT
        ? { endpoint: process.env.COMPREHEND_ENDPOINT }
        : undefined,
});
