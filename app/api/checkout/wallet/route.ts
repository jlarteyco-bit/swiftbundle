import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import {
  BUNDLE_CATALOG,
  ghsToPesewas,
  normalizeGhanaPhone,
} from "@/lib/bundleCatalog";
import { dispatchWholesaleBundle } from "@/lib/bundleFulfillment";

export async function POST(req: NextRequest) {
  let body: {
    walletPhone?: string;
    recipientPhone?: string;
    bundleSku?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const bundle = BUNDLE_CATALOG[(body.bundleSku ?? "").trim()];
  if (!bundle || !bundle.active) {
    return NextResponse.json({ error: "Invalid bundle SKU" }, { status: 400 });
  }

  const walletPhone = normalizeGhanaPhone(body.walletPhone ?? "");
  if (!walletPhone) {
    return NextResponse.json(
      { error: "Enter a valid 10-digit wallet phone number" },
      { status: 400 }
    );
  }

  const recipientPhone = normalizeGhanaPhone(
    body.recipientPhone ? body.recipientPhone : walletPhone
  );
  if (!recipientPhone) {
    return NextResponse.json(
      { error: "Enter a valid 10-digit recipient phone number" },
      { status: 400 }
    );
  }

  const amountPesewas = ghsToPesewas(bundle.priceGhs);
  const reference = `WLT_${bundle.network}_${Date.now()}_${crypto
    .randomBytes(4)
    .toString("hex")}`;

  const client = await pool.connect();
  let orderId: string;
  let nextBalance: number;

  try {
    await client.query("BEGIN");

    const { rows: wRows } = await client.query(
      `SELECT id, balance_pesewas FROM customer_wallets WHERE customer_phone = $1 FOR UPDATE`,
      [walletPhone]
    );

    if (wRows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Wallet not found" }, { status: 404 });
    }

    const walletId = wRows[0].id;
    const currentBalance = Number(wRows[0].balance_pesewas);
    if (currentBalance < amountPesewas) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: "Insufficient wallet balance",
          requiredGhs: (amountPesewas / 100).toFixed(2),
          availableGhs: (currentBalance / 100).toFixed(2),
        },
        { status: 402 }
      );
    }

    nextBalance = currentBalance - amountPesewas;
    await client.query(
      `UPDATE customer_wallets SET balance_pesewas = $2, updated_at = NOW() WHERE id = $1`,
      [walletId, nextBalance]
    );

    const { rows: ordRows } = await client.query(
      `
      INSERT INTO bundle_orders (
        paystack_reference, network, bundle_sku, bundle_label,
        data_gb, recipient_phone, amount_pesewas, status, paid_at, status_note
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'PAID', NOW(), 'Paid via customer wallet')
      RETURNING id
      `,
      [
        reference,
        bundle.network,
        bundle.sku,
        bundle.label,
        bundle.dataGb,
        recipientPhone,
        amountPesewas,
      ]
    );

    orderId = ordRows[0].id;

    await client.query(
      `
      INSERT INTO wallet_ledger (
        wallet_id, order_id, entry_type, amount_pesewas,
        balance_after_pesewas, reference, note
      )
      VALUES ($1, $2, 'DEBIT_BUNDLE', $3, $4, $5, $6)
      `,
      [
        walletId,
        orderId,
        amountPesewas,
        nextBalance,
        `LEDGER_${reference}`,
        `Wallet bundle: ${bundle.network} ${bundle.label} -> ${recipientPhone}`,
      ]
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Wallet checkout DB error:", err);
    return NextResponse.json({ error: "Wallet debit failed" }, { status: 500 });
  } finally {
    client.release();
  }

  try {
    const supplierRes = await dispatchWholesaleBundle({
      reference,
      network: bundle.network,
      phone: recipientPhone,
      bundleSku: bundle.sku,
    });

    const rawStatus = String(supplierRes.status ?? "processing").toLowerCase();
    const isDone = ["fulfilled", "completed", "delivered", "success"].includes(rawStatus);
    const status = isDone ? "FULFILLED" : "PROCESSING";

    await pool.query(
      `
      UPDATE bundle_orders
      SET
        status = $2,
        supplier_status = $3,
        fulfilled_at = CASE WHEN $2 = 'FULFILLED' THEN NOW() ELSE fulfilled_at END,
        status_note = $4
      WHERE id = $1
      `,
      [orderId, status, rawStatus, isDone ? "Delivered" : "Queued with supplier"]
    );

    return NextResponse.json({
      reference,
      status,
      remainingBalanceGhs: (nextBalance / 100).toFixed(2),
    });
  } catch (err) {
    console.error("Wallet dispatch error:", err);
    await pool.query(
      `
      UPDATE bundle_orders
      SET status = 'FAILED_REFUND_PENDING', status_note = 'Dispatch failed after wallet debit'
      WHERE id = $1
      `,
      [orderId]
    );
    return NextResponse.json(
      {
        reference,
        status: "FAILED_REFUND_PENDING",
        remainingBalanceGhs: (nextBalance / 100).toFixed(2),
      },
      { status: 202 }
    );
  }
}
