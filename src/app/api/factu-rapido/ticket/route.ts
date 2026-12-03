import { after } from "next/server";
import { authenticateQuick, QuickError } from "@/lib/quick-invoicing/server";
import { readBytes } from "@/lib/server/request-body";
import { EXPENSE_ORIGINAL_MAX_BYTES } from "@/lib/expense-originals/types";
import { originalErrorResponse, originalJson, privateOriginalResponse } from "@/lib/expense-originals/route-auth";
import { analyzeMobileTicket, receiveMobileTicket } from "@/lib/expense-originals/mobile-ticket";
import { canUseExpenseInbox } from "@/lib/expense-inbox-server";
import { hasUnlimitedAiAccessForCompany } from "@/lib/billing/unlimited-ai-access";

export const runtime = "nodejs";
export const maxDuration = 60;

async function ticketAccess(request: Request, allowBootstrap = false) {
  const context = await authenticateQuick(request, { purpose: "ticket", allowBootstrap });
  const unlimited = await hasUnlimitedAiAccessForCompany({ companyId: context.scope.company_id, user: { email: context.email } });
  if (!unlimited) {
    const inbox = await canUseExpenseInbox(context.scope.billing_user_id);
    if (!inbox.allowed) throw new QuickError(402, "INBOX_UNAVAILABLE", inbox.reason ?? "El buzón de gastos no está disponible.");
  }
  return context;
}

export async function GET(request: Request) {
  try {
    const { scope } = await ticketAccess(request, true);
    return originalJson({ companyId: scope.company_id, companyName: scope.company_name, actorId: scope.actor_id });
  } catch (error) {
    if (error instanceof QuickError) return originalJson({ error: error.message }, error.status);
    return originalJson({ error: "No se pudo abrir la empresa. Reintenta la conexión." }, 503);
  }
}

export async function POST(request: Request) {
  try {
    const { scope, email } = await ticketAccess(request);
    const mime = request.headers.get("content-type")?.split(";", 1)[0].toLowerCase() ?? "";
    let name: string;
    try { name = decodeURIComponent(request.headers.get("X-Factu-File-Name") ?? ""); }
    catch { return originalJson({ error: "El nombre del archivo no es válido." }, 400); }
    const body = await readBytes(request, { maxBytes: EXPENSE_ORIGINAL_MAX_BYTES, tooLargeMessage: "La foto supera 4 MB." });
    if (!body.ok) return privateOriginalResponse(body.response);
    const receipt = await receiveMobileTicket(scope.user_id, body.data, mime, name);
    if (receipt.status === "pending" || receipt.status === "processing") {
      after(async () => {
        await analyzeMobileTicket({ userId: scope.user_id, billingUserId: scope.billing_user_id,
          companyId: scope.company_id, email, id: receipt.id });
      });
    }
    return originalJson({ ...receipt, companyId: scope.company_id }, receipt.duplicate ? 200 : 201);
  } catch (error) {
    if (error instanceof QuickError) return originalJson({ error: error.message }, error.status);
    return originalErrorResponse(error);
  }
}
