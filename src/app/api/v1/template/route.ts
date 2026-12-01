import { buildWorkbook } from "@/lib/excel/template";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/template — sample workbook in the required format. */
export async function GET() {
  const buf = await buildWorkbook();
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": 'attachment; filename="basil-brass-guest-template.xlsx"',
    },
  });
}
