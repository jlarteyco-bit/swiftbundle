import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const authHeader = req.headers.get("authorization") ?? "";
  return authHeader === `Bearer ${secret}`;
}

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const statusApiUrl = process.env.WHOLESALE_STATUS_API_URL;
  const apiKey = process.env.WHOLESALE_API_KEY;

  if (!statusApiUrl || !apiKey) {
    return NextResponse.json(
      { error: "Wholesale status API is not configured" },
      { status: 500 }
    );
  }

  const { rows: pendingOrders } = await pool.query(
    `
    SELECT id, paystack_reference, supplier_reference, created_at
    FROM bundle_orders
    WHERE status IN ('PROCESSING', 'DISPATCHING')
      AND created_at < NOW() - INTERVAL '1 minute'
    ORDER BY created_at ASC
    LIMIT 25
    `
  );

  let fulfilledCount = 0;
  let failedCount = 0;
  let stillProcessingCount = 0;

  for (const order of pendingOrders) {
    const lookupRef = order.supplier_reference ?? order.paystack_reference;
    try {
      const res = await fetch(
        `${statusApiUrl}?reference=${encodeURIComponent(lookupRef)}`,
        {
          headers: { Authorization: `Bearer ${apiKey}` },
          cache: "no-store",
        }
      );
      if (!res.ok) {
        stillProcessingCount++;
        continue;
      }

      const data = await res.json();
      const rawStatus = String(data.status ?? "").toLowerCase();

      if (["fulfilled", "completed", "delivered", "success"].includes(rawStatus)) {
        await pool.query(
          `
          UPDATE bundle_orders
          SET status = 'FULFILLED', supplier_status = $2, fulfilled_at = NOW(), status_note = 'Confirmed delivered by supplier'
          WHERE id = $1
          `,
          [order.id, rawStatus]
        );
        fulfilledCount++;
      } else if (["failed", "rejected", "cancelled", "expired"].includes(rawStatus)) {
        await pool.query(
          `
          UPDATE bundle_orders
          SET status = 'FAILED_REFUND_PENDING', supplier_status = $2, status_note = 'Supplier reported failure'
          WHERE id = $1
          `,
          [order.id, rawStatus]
        );
        failedCount++;
      } else {
        stillProcessingCount++;
      }
    } catch {
      stillProcessingCount++;
    }
  }

  return NextResponse.json({
    checked: pendingOrders.length,
    fulfilledCount,
    failedCount,
    stillProcessingCount,
  });
}
