import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { maskGhanaPhone } from "@/lib/bundleCatalog";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ reference: string }> }
) {
  const { reference: rawRef } = await context.params;
  const reference = decodeURIComponent(rawRef ?? "").trim();

  if (!reference || reference.length > 120) {
    return NextResponse.json({ error: "Invalid order reference" }, { status: 400 });
  }

  const { rows } = await pool.query(
    `
    SELECT
      paystack_reference,
      network,
      bundle_label,
      data_gb,
      recipient_phone,
      amount_pesewas,
      status,
      status_note,
      resolution_mode,
      created_at,
      paid_at,
      fulfilled_at,
      resolved_at
    FROM bundle_orders
    WHERE paystack_reference = $1
    LIMIT 1
    `,
    [reference]
  );

  if (rows.length === 0) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const o = rows[0];
  return NextResponse.json({
    reference: o.paystack_reference,
    network: o.network,
    bundleLabel: o.bundle_label,
    dataGb: Number(o.data_gb),
    recipientPhoneMasked: maskGhanaPhone(o.recipient_phone),
    amountGhs: (Number(o.amount_pesewas) / 100).toFixed(2),
    status: o.status,
    statusNote: o.status_note,
    resolutionMode: o.resolution_mode,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    fulfilledAt: o.fulfilled_at,
    resolvedAt: o.resolved_at,
  });
}
