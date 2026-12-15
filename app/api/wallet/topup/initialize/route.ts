import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { ghsToPesewas, normalizeGhanaPhone } from "@/lib/bundleCatalog";

export const MIN_TOPUP_GHS = 10;
export const MAX_TOPUP_GHS = 5000;

export async function POST(req: NextRequest) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) {
    return NextResponse.json({ error: "Payment gateway unconfigured" }, { status: 500 });
  }

  let body: { walletPhone?: string; amountGhs?: number | string; customerEmail?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const walletPhone = normalizeGhanaPhone(body.walletPhone ?? "");
  if (!walletPhone) {
    return NextResponse.json(
      { error: "Enter a valid 10-digit Ghana mobile number" },
      { status: 400 }
    );
  }

  const rawNum =
    typeof body.amountGhs === "number"
      ? body.amountGhs
      : Number(String(body.amountGhs ?? "").replace(/[^\d.]/g, ""));

  if (!Number.isFinite(rawNum) || rawNum < MIN_TOPUP_GHS || rawNum > MAX_TOPUP_GHS) {
    return NextResponse.json(
      {
        error: `Top-up must be between GHS ${MIN_TOPUP_GHS.toFixed(
          2
        )} and GHS ${MAX_TOPUP_GHS.toFixed(2)}`,
      },
      { status: 400 }
    );
  }

  const amountGhs = Number(rawNum.toFixed(2));
  const amountPesewas = ghsToPesewas(amountGhs);
  const reference = `TOP_${walletPhone}_${Date.now()}_${crypto
    .randomBytes(4)
    .toString("hex")}`;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin;

  const customerEmail =
    body.customerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail.trim())
      ? body.customerEmail.trim()
      : `${walletPhone}@wallet.swiftbundle.gh`;

  const paystackRes = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: customerEmail,
      amount: String(amountPesewas),
      currency: "GHS",
      reference,
      channels: ["mobile_money", "card"],
      callback_url: `${siteUrl}/?walletPhone=${encodeURIComponent(walletPhone)}&topupRef=${encodeURIComponent(reference)}`,
      metadata: JSON.stringify({
        topup_type: "WALLET_TOPUP",
        wallet_phone: walletPhone,
        min_amount_pesewas: amountPesewas,
      }),
    }),
  });

  const paystackJson = await paystackRes.json();
  if (!paystackRes.ok || !paystackJson.status || !paystackJson.data) {
    return NextResponse.json(
      { error: paystackJson.message ?? "Could not start top-up" },
      { status: 502 }
    );
  }

  return NextResponse.json({
    reference: paystackJson.data.reference,
    authorizationUrl: paystackJson.data.authorization_url,
  });
}
