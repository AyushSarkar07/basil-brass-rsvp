/**
 * Gemini first; when Gemini is temporarily unavailable (rate limit, overload, timeout, 5xx) the
 * reply is read by the deterministic offline rules instead of failing. The rules are conservative:
 * anything unclear becomes "ambiguous" and gets the one clarification email, so nothing is guessed.
 * Malformed model output (invalid JSON, schema mismatch) is NOT masked: it stays AI_PARSE_FAILED.
 * The outcome records which reader was used (provider "rules-fallback" plus the Gemini error).
 */
import { isAppError } from "@/lib/errors";
import type { GuestContext, ParseOutcome, RsvpInterpreter } from "./schema";

export class FallbackInterpreter implements RsvpInterpreter {
  readonly name = "gemini";
  constructor(
    private primary: RsvpInterpreter,
    private fallback: RsvpInterpreter,
  ) {}

  async interpret(replyText: string, ctx: GuestContext): Promise<ParseOutcome> {
    try {
      return await this.primary.interpret(replyText, ctx);
    } catch (e) {
      if (!(isAppError(e) && e.retryable)) throw e; // permanent / malformed: surface it
      const out = await this.fallback.interpret(replyText, ctx);
      return { ...out, provider: "rules-fallback", model: `rules-v1 (Gemini unavailable: ${e.message.slice(0, 60)})` };
    }
  }
}
