export type EventStatus = "DRAFT" | "ACTIVE" | "CLOSING" | "CLOSED";
export type ReplyStatus = "PENDING" | "ATTENDING" | "DECLINED" | "AMBIGUOUS" | "UNRESOLVED" | "NO_REPLY" | "WAITLISTED";
export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";
export type DietaryStatus = "specified" | "none" | "not_specified";

export interface Attendee {
  attendee_type: "guest" | "plus_one";
  relation: string | null;
  dietary_status: DietaryStatus;
  dietary_requirements: string[];
}

export interface EventRow {
  id: string;
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  timezone: string;
  event_status: EventStatus;
  created_at: Date;
  started_at: Date | null;
  closes_at: Date | null;
  closed_at: Date | null;
  total_invited: number;
  final_headcount: number | null;
  clock_offset_minutes: number;
  source_filename: string | null;
  report_text: string | null;
  report_json: unknown;
}

export interface GuestRow {
  id: string;
  event_id: string;
  guest_id: string;
  row_index: number;
  name: string;
  email: string;
  vip: boolean;
  response_token: string;
  reply_status: ReplyStatus;
  final_status: FinalStatus | null;
  plus_one_count: number | null;
  party_size: number | null;
  attendee_dietary_details: Attendee[] | null;
  reply_timestamp: Date | null;
  first_clear_reply_timestamp: Date | null;
  attending_confirmed_at: Date | null;
  reminder_count: number;
  clarification_sent: boolean;
  clarification_sent_at: Date | null;
  do_not_contact: boolean;
  has_unprocessed_reply: boolean;
  allocation_status: "ALLOCATED" | "WAITLISTED" | "NOT_APPLICABLE" | null;
  allocated_seats: number;
  internal_reason: string | null;
}

export type EmailType =
  | "INVITATION"
  | "REMINDER"
  | "CLARIFICATION"
  | "CONFIRMATION"
  | "WAITLIST"
  | "VIP_ESCALATION"
  | "FINAL_REPORT"
  | "VALIDATION_FAILURE";

export interface EmailLogRow {
  id: string;
  event_id: string | null;
  guest_id: string | null;
  event_code: string | null;
  guest_code: string | null;
  email_type: EmailType;
  recipient: string;
  reply_to: string | null;
  subject: string;
  body: string;
  delivery_status: "QUEUED" | "SENDING" | "SENT" | "FAILED_RETRYABLE" | "FAILED_PERMANENT" | "BLOCKED";
  provider: string | null;
  provider_message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  next_attempt_at: Date | null;
  created_at: Date;
  sent_at: Date | null;
  idempotency_key: string;
}

export interface JobRow {
  id: string;
  event_id: string;
  guest_id: string | null;
  job_type: "SEND_INVITATIONS" | "REMINDER_ROUND" | "CLOSE_EVENT";
  payload: Record<string, unknown>;
  scheduled_at: Date;
  executed_at: Date | null;
  locked_at: Date | null;
  status: "PENDING" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED" | "SKIPPED";
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  idempotency_key: string;
}
