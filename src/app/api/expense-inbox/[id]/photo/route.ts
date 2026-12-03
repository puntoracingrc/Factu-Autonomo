import { readMobileTicket } from "@/lib/expense-originals/mobile-ticket";
import { originalErrorResponse, originalJson, originalRouteAuth, ORIGINAL_PRIVATE_HEADERS } from "@/lib/expense-originals/route-auth";

export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const access = await originalRouteAuth(request);
    if (access.response) return access.response;
    const { id } = await context.params;
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id)) return originalJson({ error: "Ticket no válido." }, 400);
    const { record, bytes } = await readMobileTicket(access.auth.userId, id);
    return new Response(new Uint8Array(bytes), { headers: {
      ...ORIGINAL_PRIVATE_HEADERS,
      "Content-Type": record.mime_type, "Content-Length": String(record.byte_size),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(record.file_name)}`,
      "X-Content-Type-Options": "nosniff", "X-Factu-Source-Sha256": record.sha256,
    } });
  } catch (error) { return originalErrorResponse(error); }
}
