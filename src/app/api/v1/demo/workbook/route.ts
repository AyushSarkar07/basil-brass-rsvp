import { DEMO_EVENT, DEMO_GUESTS } from "@/lib/demo";
import { buildWorkbook } from "@/lib/excel/template";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/demo/workbook — the 10-guest demo workbook (capacity 10, three VIPs). */
export async function GET() {
  const buf = await buildWorkbook({ event: DEMO_EVENT, guests: DEMO_GUESTS });
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": 'attachment; filename="basil-brass-demo-workbook.xlsx"',
    },
  });
}
