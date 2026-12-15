import { describe, expect, it } from "vitest";
import {
  buildFriendlyExpenseInboxAliasToken,
  buildExpenseInboxAddress,
  buildPrivateExpenseInboxAliasToken,
  classifyExpenseInboxDelivery,
  extractExpenseInboxAliasToken,
  isExpenseInboxQuotaError,
  isSupportedExpenseInboxAttachment,
  nextFriendlyExpenseInboxAliasCounter,
  normalizeExpenseInboxAliasBase,
  normalizeExpenseInboxInboundPayload,
  normalizeResendReceivedEmailMetadata,
  resolveExpenseInboxAttachmentMimeType,
  shouldRetryExpenseInboxItem,
} from "./expense-inbox";

describe("expense inbox", () => {
  it("reconoce únicamente errores que permiten comprar saldo IA", () => {
    expect(
      isExpenseInboxQuotaError(
        "Has usado los 150 escaneos incluidos este mes.",
      ),
    ).toBe(true);
    expect(isExpenseInboxQuotaError("No quedan escaneos IA disponibles.")).toBe(
      true,
    );
    expect(isExpenseInboxQuotaError("El PDF supera el límite.")).toBe(false);
  });

  it("solo reabre automáticamente el mismo registro si falló por cuota", () => {
    expect(
      shouldRetryExpenseInboxItem({
        status: "error",
        scanError: "Has usado los 150 escaneos incluidos este mes.",
        explicitRetry: false,
      }),
    ).toBe(true);
    expect(
      shouldRetryExpenseInboxItem({
        status: "error",
        scanError: "El proveedor no respondió.",
        explicitRetry: false,
      }),
    ).toBe(false);
    expect(
      shouldRetryExpenseInboxItem({
        status: "error",
        scanError: "El proveedor no respondió.",
        explicitRetry: true,
      }),
    ).toBe(true);
    expect(
      shouldRetryExpenseInboxItem({
        status: "pending",
        explicitRetry: true,
      }),
    ).toBe(false);
  });

  it("construye y lee direcciones de buzón de gastos", () => {
    const address = buildExpenseInboxAddress(
      "abc123def456",
      "facturacion-autonomos.app",
    );

    expect(address).toBe("abc123def456@facturacion-autonomos.app");
    expect(extractExpenseInboxAliasToken(address)).toBe("abc123def456");
    expect(
      extractExpenseInboxAliasToken(
        "Factu <gastos+abc123def456@facturacion-autonomos.app>",
      ),
    ).toBeNull();
  });

  it("acorta la dirección conservando el código y rechaza las variantes sustituidas", () => {
    const token = "zz-a1b2c3d4";
    const domain = "mail.facturacion-autonomos.app";
    const address = buildExpenseInboxAddress(token, domain);
    expect(address).toBe(`${token}@${domain}`);
    expect(address.length).toBe(42);
    expect(`gastos-${address}`.length - address.length).toBe(7);
    for (const recipient of [address, `Empresa <${address.toUpperCase()}>`]) {
      expect(extractExpenseInboxAliasToken(recipient, domain)).toBe(token);
    }
    for (const recipient of [`gastos-${address}`, `gastos+${address}`, `${token}@otro.example`, `${token}@${domain}.otro.example`, `${token}@@${domain}`, `corto@${domain}`, `zz.a1b2c3d4@${domain}`]) {
      expect(extractExpenseInboxAliasToken(recipient, domain)).toBeNull();
    }
  });

  it("crea alias legibles para el buzón de gastos", () => {
    expect(normalizeExpenseInboxAliasBase("Persianas Almar")).toBe(
      "persianas-almar",
    );
    expect(normalizeExpenseInboxAliasBase("Álvaro & Hijos S.L.")).toBe(
      "alvaro-hijos-s-l",
    );
    expect(buildFriendlyExpenseInboxAliasToken("Persianas Almar", 1)).toBe(
      "persianas-almar",
    );
    expect(buildFriendlyExpenseInboxAliasToken("Persianas Almar", 2)).toBe(
      "persianas-almar-2",
    );
    expect(
      nextFriendlyExpenseInboxAliasCounter("Persianas Almar", "persianas-almar"),
    ).toBe(2);
    expect(
      nextFriendlyExpenseInboxAliasCounter(
        "Persianas Almar",
        "persianas-almar-2",
      ),
    ).toBe(3);
  });

  it("crea alias legibles con sufijo privado no secuencial", () => {
    expect(
      buildPrivateExpenseInboxAliasToken(
        "Persianas Almar",
        "A1B2-C3D4-E5F6",
      ),
    ).toBe("pa-a1b2c3d4");

    const longNameAlias = buildPrivateExpenseInboxAliasToken(
      "Mi Empresa con Nombre Muy Largo",
      "1234567890",
    );
    expect(longNameAlias).toBe("mec-12345678");
    expect(buildExpenseInboxAddress(longNameAlias).length).toBeLessThanOrEqual(
      50,
    );
  });

  it("detecta cuando el dominio del buzón aún entrega en IONOS", () => {
    expect(
      classifyExpenseInboxDelivery("mail.facturacion-autonomos.app", [
        "mx00.ionos.es.",
        "mx01.ionos.es.",
      ]),
    ).toMatchObject({
      state: "needs_setup",
    });
    expect(
      classifyExpenseInboxDelivery("mail.facturacion-autonomos.app", [
        "inbound-smtp.eu-west-1.amazonaws.com.",
      ]),
    ).toMatchObject({
      state: "ready",
    });
  });

  it("acepta PDF, imágenes y documentos de factura con metadatos compatibles", () => {
    expect(
      resolveExpenseInboxAttachmentMimeType({
        filename: "factura.pdf",
        contentType: "application/octet-stream",
      }),
    ).toBe("application/pdf");
    expect(
      isSupportedExpenseInboxAttachment({
        filename: "ticket.jpg",
        contentType: "image/jpeg",
      }),
    ).toBe(true);
    expect(
      isSupportedExpenseInboxAttachment({
        filename: "pedido.xlsx",
        contentType: "application/vnd.ms-excel",
      }),
    ).toBe(true);
    for (const [filename, contentType] of [
      ["factura.docx", "image/jpeg"], ["factura.pdf", "application/msword"],
      ["factura.doc.exe", "application/msword"], ["datos.xlsm", "application/vnd.ms-excel"],
      ["datos.html", "text/xml"], ["pago.doc", "application/vnd.ms-excel"],
      ["adjuntos.zip", "application/zip"], ["datos.xml", "text/html"],
    ]) expect(isSupportedExpenseInboxAttachment({ filename, contentType })).toBe(false);
    expect(resolveExpenseInboxAttachmentMimeType({ filename: "Factura.XSIG", contentType: "text/xml; charset=UTF-8" })).toBe("application/xml");
    expect(resolveExpenseInboxAttachmentMimeType({ contentType: "application/msword" })).toBe("application/msword");
  });

  it("normaliza payloads estilo webhook de email", () => {
    const payload = normalizeExpenseInboxInboundPayload({
      To: "gastos+abc123def456@facturacion-autonomos.app",
      From: "Proveedor <facturas@proveedor.test>",
      Subject: "Factura 123",
      Attachments: [
        {
          Name: "factura.pdf",
          ContentType: "application/pdf",
          Content: "ZmFrZQ==",
        },
      ],
    });

    expect(payload).toMatchObject({
      to: ["gastos+abc123def456@facturacion-autonomos.app"],
      fromEmail: "facturas@proveedor.test",
      subject: "Factura 123",
      attachments: [
        {
          filename: "factura.pdf",
          contentType: "application/pdf",
          content: "ZmFrZQ==",
        },
      ],
    });
  });

  it("normaliza eventos reales de Resend email.received", () => {
    const payload = normalizeResendReceivedEmailMetadata({
      type: "email.received",
      created_at: "2026-02-22T23:41:12.126Z",
      data: {
        email_id: "email_123",
        from: "Proveedor <facturas@proveedor.test>",
        to: ["gastos+abc123def456@mail.facturacion-autonomos.app"],
        received_for: ["reenviado@proveedor.test"],
        subject: "Factura 123",
        attachments: [
          {
            id: "att_123",
            filename: "factura.pdf",
            content_type: "application/pdf",
            content_disposition: null,
            size: 13264,
          },
        ],
      },
    });

    expect(payload).toMatchObject({
      emailId: "email_123",
      email: {
        to: [
          "gastos+abc123def456@mail.facturacion-autonomos.app",
          "reenviado@proveedor.test",
        ],
        fromEmail: "facturas@proveedor.test",
        subject: "Factura 123",
      },
      attachments: [
        {
          id: "att_123",
          filename: "factura.pdf",
          contentType: "application/pdf",
          size: 13264,
        },
      ],
    });
  });
});
