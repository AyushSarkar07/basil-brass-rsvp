import { z } from "zod";

/** Structured output the model must return. Every field typed; unknown keys rejected. */
export const AttendeeSchema = z
  .object({
    attendee_type: z.enum(["guest", "plus_one"]),
    relation: z.string().max(40).nullable(),
    dietary_status: z.enum(["specified", "none", "not_specified"]),
    dietary_requirements: z.array(z.string().min(1).max(60)).max(6),
  })
  .strict();

export const RsvpParseSchema = z
  .object({
    intent: z.enum(["attending", "declining", "ambiguous", "unsubscribe"]),
    plus_one_count: z.number().int().min(0).max(30).nullable(),
    attendee_details: z.array(AttendeeSchema).max(31),
    confidence: z.number().min(0).max(1),
    clarification_needed: z.boolean(),
    missing_information: z.array(z.enum(["attendance", "plus_one_count", "dietary", "other"])).max(4),
  })
  .strict();

export type RsvpParse = z.infer<typeof RsvpParseSchema>;

/** Gemini responseSchema (OpenAPI subset) mirroring RsvpParseSchema. */
export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    intent: { type: "STRING", enum: ["attending", "declining", "ambiguous", "unsubscribe"] },
    plus_one_count: { type: "INTEGER", nullable: true },
    attendee_details: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          attendee_type: { type: "STRING", enum: ["guest", "plus_one"] },
          relation: { type: "STRING", nullable: true },
          dietary_status: { type: "STRING", enum: ["specified", "none", "not_specified"] },
          dietary_requirements: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["attendee_type", "relation", "dietary_status", "dietary_requirements"],
        propertyOrdering: ["attendee_type", "relation", "dietary_status", "dietary_requirements"],
      },
    },
    confidence: { type: "NUMBER" },
    clarification_needed: { type: "BOOLEAN" },
    missing_information: { type: "ARRAY", items: { type: "STRING", enum: ["attendance", "plus_one_count", "dietary", "other"] } },
  },
  required: ["intent", "plus_one_count", "attendee_details", "confidence", "clarification_needed", "missing_information"],
  propertyOrdering: ["intent", "plus_one_count", "attendee_details", "confidence", "clarification_needed", "missing_information"],
} as const;

export interface GuestContext {
  /** True when this reply answers our clarification email. */
  is_clarification_response: boolean;
}

export interface ParseOutcome {
  parse: RsvpParse;
  provider: string;
  model: string | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
}

export interface RsvpInterpreter {
  readonly name: string;
  interpret(replyText: string, ctx: GuestContext): Promise<ParseOutcome>;
}
