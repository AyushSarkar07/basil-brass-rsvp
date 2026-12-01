/** Email copy. Every subject begins with the event ID in square brackets. */
import type { EventRow, GuestRow } from "@/lib/types";

export function formatDeadline(d: Date | null, tz = "Asia/Kolkata"): string {
  if (!d) return "the RSVP deadline";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(new Date(d)) + " IST";
}

function firstName(name: string) {
  return name.trim().split(/\s+/)[0] || "there";
}

const SIGN = "\n\nWarm regards,\nThe Basil & Brass team";

type Ev = Pick<EventRow, "event_id" | "event_name" | "closes_at" | "timezone">;

export function invitationEmail(ev: Ev, g: Pick<GuestRow, "name">) {
  return {
    subject: `[${ev.event_id}] RSVP for ${ev.event_name}`,
    body:
      `Dear ${firstName(g.name)},\n\n` +
      `You are warmly invited to ${ev.event_name}. We would love to know whether you can join us.\n\n` +
      `Please simply reply to this email and let us know:\n` +
      `1. Are you attending?\n` +
      `2. Will you bring anyone?\n` +
      `3. If so, how many additional people?\n` +
      `4. Does anyone in your party have dietary requirements?\n\n` +
      `For example: "Yes, I'll attend with my wife. I'm vegetarian and she is vegan."\n\n` +
      `Please reply by ${formatDeadline(ev.closes_at, ev.timezone)}.` +
      SIGN,
  };
}

export function reminderEmail(ev: Ev, g: Pick<GuestRow, "name">, n: number) {
  return {
    subject: `[${ev.event_id}] Reminder: RSVP for ${ev.event_name}`,
    body:
      `Dear ${firstName(g.name)},\n\n` +
      `${n === 2 ? "A final gentle reminder" : "A gentle reminder"} — we haven't yet received your RSVP for ${ev.event_name}.\n\n` +
      `Please reply to this email to tell us whether you're attending, whether you'll bring anyone (and how many), ` +
      `and any dietary requirements in your party.\n\n` +
      `Replies close at ${formatDeadline(ev.closes_at, ev.timezone)}.` +
      SIGN,
  };
}

export function clarificationEmail(ev: Ev, g: Pick<GuestRow, "name">) {
  return {
    subject: `[${ev.event_id}] Please clarify your RSVP`,
    body:
      `Dear ${firstName(g.name)},\n\n` +
      `Thanks for replying! Just to confirm, will you be attending ${ev.event_name}? ` +
      `If yes, how many additional guests will you bring, and does anyone have dietary requirements?\n\n` +
      `A short reply such as "Yes, just me" or "Yes, plus 2 guests" is perfect.` +
      SIGN,
  };
}

export function waitlistEmail(ev: Ev, g: Pick<GuestRow, "name">) {
  return {
    subject: `[${ev.event_id}] Waitlist update for ${ev.event_name}`,
    body:
      `Dear ${firstName(g.name)},\n\n` +
      `Thank you for confirming you'd like to attend ${ev.event_name}. Unfortunately the venue has reached capacity, ` +
      `so your party has been placed on the waitlist. Your seats are not confirmed at this time.\n\n` +
      `The host will contact you directly if seats become available.` +
      SIGN,
  };
}

export function escalationEmail(ev: Pick<EventRow, "event_id" | "event_name">, g: Pick<GuestRow, "guest_id" | "name" | "vip" | "reply_status">) {
  const what =
    g.reply_status === "PENDING"
      ? "This VIP did not reply to the invitation or reminders."
      : "This VIP replied, but no clear answer could be established (including after any clarification).";
  return {
    subject: `[${ev.event_id}] ESCALATION [${g.guest_id}]`,
    body:
      `VIP escalation — host decision required\n\n` +
      `Event ID: ${ev.event_id}\n` +
      `Event: ${ev.event_name}\n` +
      `Guest ID: ${g.guest_id}\n` +
      `Guest name: ${g.name}\n` +
      `VIP status: VIP\n\n` +
      `No clear response was received from this guest before the RSVP window closed. ${what}\n` +
      `The guest has NOT been included in the final headcount (final status: NO_REPLY) and no seats have been allocated.\n\n` +
      `You, the host, must decide how to handle this guest. The system will not allocate seats automatically.\n\n` +
      `— Basil & Brass RSVP system`,
  };
}

export function finalReportEmail(ev: Pick<EventRow, "event_id">, reportText: string) {
  return { subject: `[${ev.event_id}] Final headcount`, body: reportText };
}

export function validationFailureEmail(eventCode: string | null, filename: string | null, errors: { message: string }[]) {
  const list = errors.slice(0, 25).map((e) => `- ${e.message}`).join("\n");
  return {
    subject: `[${eventCode ?? "NO-EVENT-ID"}] Guest list validation failed`,
    body:
      `The guest list${filename ? ` (${filename.replace(/[\r\n]/g, "").slice(0, 120)})` : ""} could not be accepted, so no invitations were sent.\n\n` +
      `Problems found:\n${list}\n\nPlease correct the workbook and upload it again.\n\n— Basil & Brass RSVP system`,
  };
}

/** The reply-back after a clear answer. It confirms what was recorded and never promises a seat. */
export function confirmationEmail(
  ev: Ev,
  g: Pick<GuestRow, "name" | "party_size" | "plus_one_count">,
  kind: "ATTEND" | "DECLINE",
  dietary: { who: string; diet: string }[] = [],
) {
  if (kind === "DECLINE") {
    return {
      subject: `[${ev.event_id}] RSVP received for ${ev.event_name}`,
      body:
        `Dear ${firstName(g.name)},\n\n` +
        `Thank you for letting us know. We have recorded that you will not be attending ${ev.event_name}, ` +
        `and we will not send you any reminders.\n\n` +
        `If your plans change, just reply to this email before ${formatDeadline(ev.closes_at, ev.timezone)}.` +
        SIGN,
    };
  }
  const plus = g.plus_one_count ?? 0;
  const party = plus === 0 ? "just you" : `you and ${plus} guest${plus === 1 ? "" : "s"} (party of ${g.party_size})`;
  const diets = dietary.length ? `\nDietary requirements:\n${dietary.map((d) => `- ${d.who}: ${d.diet}`).join("\n")}\n` : "";
  return {
    subject: `[${ev.event_id}] RSVP received for ${ev.event_name}`,
    body:
      `Dear ${firstName(g.name)},\n\n` +
      `Thank you for your reply. We have recorded:\n\n` +
      `Attending: yes, ${party}\n` +
      diets +
      `\nSeats are confirmed when RSVPs close at ${formatDeadline(ev.closes_at, ev.timezone)}; ` +
      `if the venue fills up we will write to you. If anything above is wrong, just reply to this email.` +
      SIGN,
  };
}
