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

  const mode =
    (process.env.FAILED_BUNDLE_RESOLUTION_MODE ?? "WALLET_CREDIT").toUpperCase() ===
    "PAYSTACK_REFUND"
      ? "PAYSTACK_REFUND"
      : "WALLET_CREDIT";

  const { rows: failedOrders } = await pool.query(
    `
    SELECT *
    FROM bundle_orders
    WHERE status = 'FAILED_REFUND_PENDING'
    ORDER BY created_at ASC
    LIMIT 20
    `
  );

  let resolvedCount = 0;
  let reviewCount = 0;

  for (const order of failedOrders) {
    const amountPesewas = Number(order.amount_pesewas);
    const isWalletOrder = String(order.paystack_reference).startsWith("WLT_");

    if (mode === "WALLET_CREDIT" || isWalletOrder) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        const existingRefund = await client.query(
          `SELECT id FROM wallet_ledger WHERE order_id = $1 AND entry_type = 'CREDIT_REFUND' LIMIT 1`,
          [order.id]
        );
        if (existingRefund.rows.length > 0) {
          await client.query(
            `
            UPDATE bundle_orders
            SET status = 'FULFILLED', resolution_mode = 'WALLET_CREDIT', resolved_at = COALESCE(resolved_at, NOW())
            WHERE id = $1
            `,
            [order.id]
          );
          await client.query("COMMIT");
          resolvedCount++;
          continue;
        }

        const { rows: wRows } = await client.query(
          `
          INSERT INTO customer_wallets (customer_phone, customer_email, balance_pesewas)
          VALUES ($1, $2, 0)
          ON CONFLICT (customer_phone)
          DO UPDATE SET customer_email = COALESCE(EXCLUDED.customer_email, customer_wallets.customer_email)
          RETURNING id
          `,
          [order.recipient_phone, order.customer_email]
        );

        const walletId = wRows[0].id;
        const locked = await client.query(
          `SELECT balance_pesewas FROM customer_wallets WHERE id = $1 FOR UPDATE`,
          [walletId]
        );

        const currentBal = Number(locked.rows[0].balance_pesewas);
        const nextBal = currentBal + amountPesewas;

        await client.query(
          `UPDATE customer_wallets SET balance_pesewas = $2, updated_at = NOW() WHERE id = $1`,
          [walletId, nextBal]
        );

        await client.query(
          `
          INSERT INTO wallet_ledger (
            wallet_id, order_id, entry_type, amount_pesewas,
            balance_after_pesewas, reference, note
          )
          VALUES ($1, $2, 'CREDIT_REFUND', $3, $4, $5, $6)
          `,
          [
            walletId,
            order.id,
            amountPesewas,
            nextBal,
            `REF_${order.paystack_reference}`,
            `Refund credit for failed bundle ${order.paystack_reference}`,
          ]
        );

        await client.query(
          `
          UPDATE bundle_orders
          SET
            status = 'FULFILLED',
            resolution_mode = 'WALLET_CREDIT',
            resolved_at = NOW(),
            status_note = 'Refunded to customer wallet balance'
          WHERE id = $1
          `,
          [order.id]
        );

        await client.query("COMMIT");
        resolvedCount++;
      } catch (err) {
        await client.query("ROLLBACK");
        console.error("Wallet refund credit error:", err);
        reviewCount++;
      } finally {
        client.release();
      }
    } else {
      const secretKey = process.env.PAYSTACK_SECRET_KEY;
      if (!secretKey || !order.paystack_reference) {
        reviewCount++;
        continue;
      }

      try {
        const res = await fetch("https://api.paystack.co/refund", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            transaction: order.paystack_reference,
            amount: amountPesewas,
            currency: "GHS",
            customer_note: `SwiftBundle GH refund for ${order.paystack_reference}`,
          }),
        });

        const json = await res.json();
        if (!res.ok || !json.status) {
          await pool.query(
            `
            UPDATE bundle_orders
            SET status = 'NEEDS_MANUAL_REVIEW', status_note = $2
            WHERE id = $1
            `,
            [order.id, String(json.message ?? "Paystack refund rejected").slice(0, 200)]
          );
          reviewCount++;
          continue;
        }

        const refundId = json.data?.id ? String(json.data.id) : null;
        await pool.query(
          `
          UPDATE bundle_orders
          SET
            status = 'FULFILLED',
            resolution_mode = 'PAYSTACK_REFUND',
            paystack_refund_id = $2,
            resolved_at = NOW(),
            status_note = 'Paystack refund initiated'
          WHERE id = $1
          `,
          [order.id, refundId]
        );
        resolvedCount++;
      } catch {
        reviewCount++;
      }
    }
  }

  return NextResponse.json({
    processed: failedOrders.length,
    resolvedCount,
    reviewCount,
  });
}
