import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { maskGhanaPhone, normalizeGhanaPhone } from "@/lib/bundleCatalog";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ phone: string }> }
) {
  const { phone: rawPhone } = await context.params;
  const normalizedPhone = normalizeGhanaPhone(decodeURIComponent(rawPhone ?? "").trim());
  if (!normalizedPhone) {
    return NextResponse.json({ error: "Invalid Ghana phone number" }, { status: 400 });
  }

  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "15");
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), 50)
      : 15;

  const { rows: wRows } = await pool.query(
    `SELECT id, balance_pesewas, updated_at FROM customer_wallets WHERE customer_phone = $1 LIMIT 1`,
    [normalizedPhone]
  );

  if (wRows.length === 0) {
    return NextResponse.json({
      exists: false,
      walletPhone: normalizedPhone,
      walletPhoneMasked: maskGhanaPhone(normalizedPhone),
      balancePesewas: 0,
      balanceGhs: "0.00",
      transactions: [],
    });
  }

  const wallet = wRows[0];
  const { rows: txRows } = await pool.query(
    `
    SELECT id, entry_type, amount_pesewas, balance_after_pesewas, reference, note, created_at
    FROM wallet_ledger
    WHERE wallet_id = $1
    ORDER BY created_at DESC
    LIMIT $2
    `,
    [wallet.id, limit]
  );

  return NextResponse.json({
    exists: true,
    walletPhone: normalizedPhone,
    walletPhoneMasked: maskGhanaPhone(normalizedPhone),
    balancePesewas: Number(wallet.balance_pesewas),
    balanceGhs: (Number(wallet.balance_pesewas) / 100).toFixed(2),
    transactions: txRows.map((t) => ({
      id: t.id,
      entryType: t.entry_type,
      amountGhs: (Number(t.amount_pesewas) / 100).toFixed(2),
      balanceAfterGhs: (Number(t.balance_after_pesewas) / 100).toFixed(2),
      reference: t.reference,
      note: t.note,
      createdAt: t.created_at,
    })),
  });
}
