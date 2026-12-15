import { readInboxDocument } from "@/lib/expense-originals/server";
import {
  originalDownload,
  originalErrorResponse,
  originalJson,
  originalRouteAuth,
} from "@/lib/expense-originals/route-auth";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const access = await originalRouteAuth(request);
    if (access.response) return access.response;
    const { id } = await context.params;
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id))
      return originalJson({ error: "Documento no válido." }, 400);
    return originalDownload(await readInboxDocument(access.auth.userId, id));
  } catch (error) {
    return originalErrorResponse(error);
  }
}
