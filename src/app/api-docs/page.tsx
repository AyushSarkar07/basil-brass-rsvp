import { Section } from "@/components/ui";

export const metadata = { title: "API — Basil & Brass" };

const ENDPOINTS: [string, string, string, string][] = [
  ["POST", "/api/v1/events/upload", "multipart: file=<.xlsx> [replace=true] [validate_only=true]", "Validate the workbook and create a DRAFT event. Nothing is emailed."],
  ["POST", "/api/v1/events/{event_id}/start", "—", "Send one invitation per guest; schedule reminders and closing."],
  ["GET", "/api/v1/events", "—", "List events."],
  ["GET", "/api/v1/events/{event_id}", "—", "Status, counts, projected capacity, job timeline. Runs due jobs."],
  ["GET", "/api/v1/events/{event_id}/guests", "—", "Guest records in spreadsheet order."],
  ["POST", "/api/v1/events/{event_id}/replies", '{ "guest_id": "G001", "text": "...", "message_id": "optional" }', "Process an inbound reply (or use token). Idempotent by message_id."],
  ["GET", "/api/v1/events/{event_id}/emails", "—", "Outbound outbox and inbound replies."],
  ["POST", "/api/v1/events/{event_id}/finalize", "—", "Close the window now, escalate VIPs, allocate, notify waitlist, email report once."],
  ["GET", "/api/v1/events/{event_id}/report", "?format=json|text|csv", "The final report."],
  ["GET", "/api/v1/events/{event_id}/audit", "—", "Audit trail."],
  ["GET", "/api/v1/metrics", "—", "Operational metrics (AI calls, latency, tokens, cost, failures)."],
  ["GET|POST", "/api/v1/scheduler/run", "Authorization: Bearer CRON_SECRET (when set)", "Run all due jobs (cron target)."],
  ["POST", "/api/v1/webhooks/inbound", "x-bb-timestamp, x-bb-signature", "Generic HMAC-signed inbound email."],
  ["POST", "/api/v1/webhooks/resend", "svix-id, svix-timestamp, svix-signature", "Resend email.received webhook."],
  ["GET", "/api/v1/template", "—", "Sample workbook."],
  ["GET", "/api/v1/health", "—", "Mode and database check."],
  ["POST", "/api/v1/demo/events/{event_id}/reply", '{ "guest_id", "text" }', "DEMO (mock mode only): simulate a reply."],
  ["POST", "/api/v1/demo/events/{event_id}/advance", '{ "minutes": 15 }', "DEMO: advance the simulated clock and run due jobs."],
  ["POST", "/api/v1/demo/events/{event_id}/close", "—", "DEMO: jump to the deadline and finalise."],
  ["POST", "/api/v1/demo/events/{event_id}/reset", "—", "DEMO: delete the event."],
];

export default function ApiDocs() {
  return (
    <div className="space-y-6">
      <div className="rise">
        <div className="eyebrow">For integrations and automated assessment</div>
        <h1 className="font-display text-4xl font-semibold text-forest-800">HTTP API</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Every response is JSON with <code>ok</code>. Errors are <code>{'{ ok: false, error: { code, message, retryable, attempts, next_action, details? } }'}</code>.
          In mock mode no authentication is needed; in live mode mutating endpoints need <code>Authorization: Bearer ADMIN_API_TOKEN</code>. Full reference: docs/API.md in the repository.
        </p>
      </div>
      <Section eyebrow="Reference" title="Endpoints">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wider text-muted">
              <tr><th className="py-2 pr-3">Method</th><th className="py-2 pr-3">Path</th><th className="py-2 pr-3">Input</th><th className="py-2">Purpose</th></tr>
            </thead>
            <tbody>
              {ENDPOINTS.map(([m, p, i, d]) => (
                <tr key={m + p} className="border-t border-line align-top">
                  <td className="py-2 pr-3 font-mono text-xs font-semibold text-brass-600">{m}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{p}</td>
                  <td className="py-2 pr-3 font-mono text-xs text-muted">{i}</td>
                  <td className="py-2">{d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section eyebrow="Example" title="Upload with curl">
        <pre className="overflow-x-auto rounded-xl bg-forest-950 p-4 font-mono text-xs text-ivory-100">{`curl -F "file=@guests.xlsx" https://<host>/api/v1/events/upload
curl -X POST https://<host>/api/v1/events/EV-01/start
curl -X POST -H 'content-type: application/json' \\
  -d '{"guest_id":"G001","text":"Yes, I will attend with my wife. I am vegetarian and she is vegan."}' \\
  https://<host>/api/v1/events/EV-01/replies
curl -X POST https://<host>/api/v1/events/EV-01/finalize
curl "https://<host>/api/v1/events/EV-01/report?format=text"`}</pre>
      </Section>
    </div>
  );
}
