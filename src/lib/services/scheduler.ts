/**
 * Database-backed scheduler. Jobs survive restarts (they live in the jobs table), are claimed
 * atomically (single winner even under concurrent runs), retried with bounded backoff, and every
 * handler is idempotent. Triggered by: Vercel Cron / external cron → /api/v1/scheduler/run,
 * lazily on event reads, and by the demo time-advance tool.
 */
import type { AppContext } from "@/lib/context";
import { isAppError } from "@/lib/errors";
import type { EmailLogRow, EventRow, JobRow } from "@/lib/types";
import { MAX_TOTAL_ATTEMPTS, sendClaimed, validateRecipient } from "./email/dispatch";
import { sendAllInvitations } from "./events";
import { closeAndFinalizeEvent } from "./finalize";
import { runReminderRound } from "./reminders";
import { processStoredReply } from "./replies";
import { pollInbound } from "./inbound-gmail";
import { audit, eventNow, getEventById, getGuest, isWindowOpen } from "./repo";

const STALE_LOCK_MS = 5 * 60_000;

export interface SchedulerRunResult {
  jobs_run: { id: string; job_type: string; status: string; detail?: unknown }[];
  emails_retried: number;
  replies_retried: number;
  failures: number;
  inbox?: { polled: boolean; processed: number; skipped: number; errors: number };
}

async function dueJobs(ctx: AppContext, eventId?: string): Promise<(JobRow & { clock_offset_minutes: number })[]> {
  const now = ctx.clock.now();
  const stale = new Date(now.getTime() - STALE_LOCK_MS);
  return ctx.db.query(
    `select j.*, e.clock_offset_minutes from jobs j join events e on e.id = j.event_id
     where (j.status = 'PENDING' or (j.status = 'RUNNING' and j.locked_at < $2))
       and j.scheduled_at <= $1::timestamptz + make_interval(mins => e.clock_offset_minutes)
       and ($3::uuid is null or j.event_id = $3::uuid)
     order by j.scheduled_at, case j.job_type when 'SEND_INVITATIONS' then 0 when 'REMINDER_ROUND' then 1 else 2 end
     limit 50`,
    [now, stale, eventId ?? null],
  );
}

async function claim(ctx: AppContext, job: JobRow): Promise<JobRow | null> {
  const now = ctx.clock.now();
  const rows = await ctx.db.query<JobRow>(
    `update jobs set status = 'RUNNING', attempts = attempts + 1, locked_at = $2
     where id = $1 and (status = 'PENDING' or (status = 'RUNNING' and locked_at < $3)) returning *`,
    [job.id, now, new Date(now.getTime() - STALE_LOCK_MS)],
  );
  return rows[0] ?? null;
}

async function runJob(ctx: AppContext, job: JobRow): Promise<{ status: "DONE" | "SKIPPED"; detail?: unknown }> {
  const ev = await getEventById(ctx.db, job.event_id);
  switch (job.job_type) {
    case "SEND_INVITATIONS":
      if (ev.event_status !== "ACTIVE") return { status: "SKIPPED" };
      return { status: "DONE", detail: await sendAllInvitations(ctx, ev) };
    case "REMINDER_ROUND": {
      const round = Number(job.payload?.round);
      if (!isWindowOpen(ctx, ev) || !(round === 1 || round === 2)) return { status: "SKIPPED", detail: "window closed or invalid round" };
      return { status: "DONE", detail: await runReminderRound(ctx, ev, round) };
    }
    case "CLOSE_EVENT": {
      if (ev.event_status === "CLOSED") return { status: "SKIPPED" };
      const r = await closeAndFinalizeEvent(ctx, ev.id);
      return { status: "DONE", detail: { headcount: r.report.total_headcount } };
    }
  }
}

/**
 * TOOL: run_due_jobs
 * Description: Execute every job whose (event-relative) time has come, then retry failed emails
 *   and transient reply-interpretation failures. Error codes: SCHEDULER_FAILURE (per job, recorded).
 * Retry: each job up to max_attempts with exponential backoff. Safe to call concurrently: yes.
 */
export async function runDueJobs(ctx: AppContext, opts: { eventId?: string; forcePoll?: boolean } = {}): Promise<SchedulerRunResult> {
  const result: SchedulerRunResult = { jobs_run: [], emails_retried: 0, replies_retried: 0, failures: 0 };
  // Replies first, so a guest who answered just before a reminder round is not reminded.
  result.inbox = await pollInbound(ctx, { force: opts.forcePoll });
  for (let iter = 0; iter < 20; iter++) {
    const jobs = await dueJobs(ctx, opts.eventId);
    if (!jobs.length) break;
    let progressed = false;
    for (const j of jobs) {
      const claimed = await claim(ctx, j);
      if (!claimed) continue;
      progressed = true;
      try {
        const r = await runJob(ctx, claimed);
        await ctx.db.query(`update jobs set status = $2, executed_at = $3, last_error = null where id = $1`, [claimed.id, r.status, ctx.clock.now()]);
        result.jobs_run.push({ id: claimed.id, job_type: claimed.job_type, status: r.status, detail: r.detail });
      } catch (e) {
        result.failures++;
        const msg = isAppError(e) ? `${e.code}: ${e.message}` : "SCHEDULER_FAILURE";
        const final = claimed.attempts >= claimed.max_attempts || (isAppError(e) && !e.retryable && e.code !== "DATABASE_ERROR");
        const backoffMin = Math.min(10, 2 ** claimed.attempts) / 2;
        await ctx.db.query(
          `update jobs set status = $2, last_error = $3, locked_at = null, scheduled_at = case when $2 = 'PENDING' then scheduled_at + make_interval(secs => $4) else scheduled_at end where id = $1`,
          [claimed.id, final ? "FAILED" : "PENDING", msg.slice(0, 300), backoffMin * 60],
        );
        await audit(ctx.db, { event_id: claimed.event_id, action: "JOB_FAILED", next: { job_type: claimed.job_type, attempts: claimed.attempts, final }, reason: msg });
        result.jobs_run.push({ id: claimed.id, job_type: claimed.job_type, status: final ? "FAILED" : "RETRY_SCHEDULED", detail: msg });
      }
    }
    if (!progressed) break;
  }
  result.emails_retried = await retryFailedEmails(ctx, opts.eventId);
  result.replies_retried = await retryFailedReplies(ctx, opts.eventId);
  await purgeExpiredReplies(ctx);
  return result;
}

/** Retry FAILED_RETRYABLE emails whose backoff has elapsed, re-checking eligibility first. */
async function retryFailedEmails(ctx: AppContext, eventId?: string): Promise<number> {
  const now = ctx.clock.now();
  // Recover rows stuck in SENDING after a crash.
  await ctx.db.query(`update email_logs set delivery_status = 'FAILED_RETRYABLE', next_attempt_at = $1 where delivery_status = 'SENDING' and created_at < $2`, [
    now, new Date(now.getTime() - 10 * 60_000),
  ]);
  const rows = await ctx.db.query<EmailLogRow & { clock_offset_minutes: number | null }>(
    `select l.*, e.clock_offset_minutes from email_logs l left join events e on e.id = l.event_id
     where l.delivery_status = 'FAILED_RETRYABLE' and l.attempts < $2
       and l.next_attempt_at <= $1::timestamptz + make_interval(mins => coalesce(e.clock_offset_minutes, 0))
       and ($3::uuid is null or l.event_id = $3::uuid) order by l.created_at limit 100`,
    [now, MAX_TOTAL_ATTEMPTS, eventId ?? null],
  );
  let n = 0;
  for (const row of rows) {
    const ev = row.event_id ? await getEventById(ctx.db, row.event_id) : null;
    const guest = row.guest_id ? await getGuest(ctx.db, row.guest_id) : null;
    let ok = (await validateRecipient(ctx.db, { type: row.email_type, recipient: row.recipient, event: ev, guest, hostEmailOverride: row.recipient })).allowed;
    if (ok && ev && guest && row.email_type === "REMINDER") ok = isWindowOpen(ctx, ev) && guest.reply_status === "PENDING";
    if (ok && ev && guest && row.email_type === "CLARIFICATION") ok = ev.event_status === "ACTIVE" && guest.reply_status === "AMBIGUOUS";
    if (ok && guest && row.email_type === "CONFIRMATION") ok = !guest.do_not_contact;
    if (ok && ev && guest && row.email_type === "INVITATION") ok = ev.event_status === "ACTIVE";
    if (!ok) {
      await ctx.db.query(`update email_logs set delivery_status = 'BLOCKED', error_code = 'NO_LONGER_ELIGIBLE', next_attempt_at = null where id = $1`, [row.id]);
      continue;
    }
    const claimed = await ctx.db.query<EmailLogRow>(`update email_logs set delivery_status = 'SENDING' where id = $1 and delivery_status = 'FAILED_RETRYABLE' returning *`, [row.id]);
    if (!claimed[0]) continue;
    await sendClaimed(ctx, claimed[0]);
    n++;
  }
  return n;
}

async function retryFailedReplies(ctx: AppContext, eventId?: string): Promise<number> {
  const rows = await ctx.db.query<{ id: string; event_id: string }>(
    `select r.id, r.event_id from reply_logs r join events e on e.id = r.event_id
     where ((r.processing_status = 'FAILED' and r.error_code = 'AI_PARSE_FAILED_TRANSIENT') or (r.processing_status = 'PROCESSING' and r.locked_at < $2))
       and r.attempts < 3 and e.event_status = 'ACTIVE'
       and ($1::uuid is null or r.event_id = $1::uuid) limit 20`,
    [eventId ?? null, new Date(ctx.clock.now().getTime() - 5 * 60_000)],
  );
  let n = 0;
  for (const r of rows) {
    const ev = await getEventById(ctx.db, r.event_id);
    if (!isWindowOpen(ctx, ev)) continue;
    try {
      await processStoredReply(ctx, r.id);
    } catch {
      /* recorded by processStoredReply */
    }
    n++;
  }
  return n;
}

/** Limited retention of sensitive email contents. */
async function purgeExpiredReplies(ctx: AppContext) {
  const cutoff = new Date(ctx.clock.now().getTime() - ctx.config.rawReplyRetentionDays * 86_400_000);
  await ctx.db.query(
    `update reply_logs set raw_reply = null where raw_reply is not null and event_id in (select id from events where event_status = 'CLOSED' and closed_at < $1)`,
    [cutoff],
  );
}

/** Demo-only: move an event's simulated clock forward and run whatever becomes due. */
export async function advanceEventClock(ctx: AppContext, ev: EventRow, minutes: number) {
  await ctx.db.query(`update events set clock_offset_minutes = clock_offset_minutes + $2 where id = $1`, [ev.id, Math.round(minutes)]);
  await audit(ctx.db, { event_id: ev.id, action: "DEMO_TIME_ADVANCED", next: { minutes }, actor: "demo" });
  return runDueJobs(ctx, { eventId: ev.id });
}

export function minutesUntilClose(ctx: AppContext, ev: EventRow): number | null {
  if (!ev.closes_at) return null;
  return (new Date(ev.closes_at).getTime() - eventNow(ctx, ev).getTime()) / 60_000;
}
