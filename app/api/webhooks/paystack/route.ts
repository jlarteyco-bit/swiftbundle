import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { BUNDLE_CATALOG, normalizeGhanaPhone } from "@/lib/bundleCatalog";
import {
  dispatchWholesaleBundle,
  verifyPaystackTransaction,
  verifyPaystackWebhook,
} from "@/lib/bundleFulfillment";

export async function POST(req: NextRequest) {
  const rawBody = Buffer.from(await req.arrayBuffer());
  const paystackSig = req.headers.get("x-paystack-signature-256");
  const legacySig = req.headers.get("x-paystack-signature");

  const validSig = verifyPaystackWebhook(rawBody, paystackSig, legacySig);
  if (!validSig) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: { event?: string; data?: Record<string, unknown> };
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (event.event !== "charge.success" || !event.data) {
    return NextResponse.json({ received: true, ignored: event.event });
  }

  const reference = String(event.data.reference ?? "").trim();
  if (!reference) {
    return NextResponse.json({ error: "Missing transaction reference" }, { status: 400 });
  }

  const tx = await verifyPaystackTransaction(reference);
  if (!tx || tx.status !== "success") {
    return NextResponse.json({ error: "Transaction not successful" }, { status: 400 });
  }

  const paidAmountPesewas = Number(tx.amount ?? 0);
  const paystackTxId = tx.id ? String(tx.id) : null;
  const meta =
    typeof tx.metadata === "string"
      ? JSON.parse(tx.metadata)
      : (tx.metadata ?? {});

  // Handle WALLET_TOPUP
  if (meta.topup_type === "WALLET_TOPUP" || reference.startsWith("TOP_")) {
    const walletPhone = normalizeGhanaPhone(String(meta.wallet_phone ?? ""));
    const minExpected = Number(meta.min_amount_pesewas ?? 0);

    if (!walletPhone || paidAmountPesewas <= 0) {
      return NextResponse.json({ error: "Invalid top-up metadata" }, { status: 400 });
    }
    if (minExpected > 0 && paidAmountPesewas < minExpected) {
      return NextResponse.json({ error: "Paid amount below expected" }, { status: 400 });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const existing = await client.query(
        `SELECT id FROM wallet_ledger WHERE paystack_reference = $1 LIMIT 1`,
        [reference]
      );
      if (existing.rows.length > 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ received: true, idempotent: true });
      }

      const { rows: wRows } = await client.query(
        `
        INSERT INTO customer_wallets (customer_phone, customer_email, balance_pesewas)
        VALUES ($1, $2, 0)
        ON CONFLICT (customer_phone)
        DO UPDATE SET customer_email = COALESCE(EXCLUDED.customer_email, customer_wallets.customer_email)
        RETURNING id, balance_pesewas
        `,
        [walletPhone, tx.customer?.email ?? null]
      );

      const walletId = wRows[0].id;
      const locked = await client.query(
        `SELECT balance_pesewas FROM customer_wallets WHERE id = $1 FOR UPDATE`,
        [walletId]
      );

      const currentBal = Number(locked.rows[0].balance_pesewas);
      const nextBal = currentBal + paidAmountPesewas;

      await client.query(
        `UPDATE customer_wallets SET balance_pesewas = $2, updated_at = NOW() WHERE id = $1`,
        [walletId, nextBal]
      );

      await client.query(
        `
        INSERT INTO wallet_ledger (
          wallet_id, entry_type, amount_pesewas, balance_after_pesewas,
          reference, paystack_reference, note
        )
        VALUES ($1, 'TOPUP_MOMO', $2, $3, $4, $5, 'Paystack wallet top-up')
        `,
        [walletId, paidAmountPesewas, nextBal, `LEDGER_${reference}`, reference]
      );

      await client.query("COMMIT");
      return NextResponse.json({ received: true, walletCredited: true });
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("Wallet topup webhook error:", err);
      return NextResponse.json({ error: "Top-up ledger failed" }, { status: 500 });
    } finally {
      client.release();
    }
  }

  // Handle DATA_BUNDLE order
  const { rows: orderRows } = await pool.query(
    `SELECT * FROM bundle_orders WHERE paystack_reference = $1 LIMIT 1`,
    [reference]
  );

  if (orderRows.length === 0) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const order = orderRows[0];
  if (Number(order.amount_pesewas) !== paidAmountPesewas) {
    await pool.query(
      `
      UPDATE bundle_orders
      SET status = 'NEEDS_MANUAL_REVIEW', status_note = 'Amount mismatch on Paystack verify'
      WHERE id = $1
      `,
      [order.id]
    );
    return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
  }

  if (
    ["PAID", "DISPATCHING", "PROCESSING", "FULFILLED", "FAILED_REFUND_PENDING"].includes(
      order.status
    )
  ) {
    return NextResponse.json({ received: true, alreadyProcessed: order.status });
  }

  await pool.query(
    `
    UPDATE bundle_orders
    SET
      status = 'DISPATCHING',
      paystack_tx_id = COALESCE($2, paystack_tx_id),
      paid_at = COALESCE(paid_at, NOW()),
      status_note = 'Payment verified; dispatching to supplier'
    WHERE id = $1
    `,
    [order.id, paystackTxId]
  );

  const bundle = BUNDLE_CATALOG[order.bundle_sku];
  if (!bundle) {
    await pool.query(
      `
      UPDATE bundle_orders
      SET status = 'FAILED_REFUND_PENDING', status_note = 'Unknown bundle SKU at dispatch'
      WHERE id = $1
      `,
      [order.id]
    );
    return NextResponse.json({ received: true, status: "FAILED_REFUND_PENDING" });
  }

  try {
    const supplierRes = await dispatchWholesaleBundle({
      reference,
      network: order.network,
      phone: order.recipient_phone,
      bundleSku: order.bundle_sku,
    });

    const rawStatus = String(supplierRes.status ?? "processing").toLowerCase();
    const isDone = ["fulfilled", "completed", "delivered", "success"].includes(rawStatus);
    const nextStatus = isDone ? "FULFILLED" : "PROCESSING";
    const supplierRef = supplierRes.reference ? String(supplierRes.reference) : null;

    await pool.query(
      `
      UPDATE bundle_orders
      SET
        status = $2,
        supplier_reference = COALESCE($3, supplier_reference),
        supplier_status = $4,
        fulfilled_at = CASE WHEN $2 = 'FULFILLED' THEN NOW() ELSE fulfilled_at END,
        status_note = $5
      WHERE id = $1
      `,
      [
        order.id,
        nextStatus,
        supplierRef,
        rawStatus,
        isDone ? "Bundle delivered" : "Supplier processing bundle",
      ]
    );

    return NextResponse.json({ received: true, status: nextStatus });
  } catch (err) {
    console.error("Webhook wholesale dispatch failed:", err);
    await pool.query(
      `
      UPDATE bundle_orders
      SET status = 'FAILED_REFUND_PENDING', status_note = 'Supplier dispatch error'
      WHERE id = $1
      `,
      [order.id]
    );
    return NextResponse.json({ received: true, status: "FAILED_REFUND_PENDING" });
  }
}
