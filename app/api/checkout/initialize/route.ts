import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import {
  BUNDLE_CATALOG,
  ghsToPesewas,
  normalizeGhanaPhone,
} from "@/lib/bundleCatalog";

export async function POST(req: NextRequest) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) {
    return NextResponse.json(
      { error: "Payment gateway is not configured" },
      { status: 500 }
    );
  }

  let body: {
    bundleSku?: string;
    recipientPhone?: string;
    customerEmail?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const sku = (body.bundleSku ?? "").trim();
  const bundle = BUNDLE_CATALOG[sku];
  if (!bundle || !bundle.active) {
    return NextResponse.json(
      { error: "Selected data bundle is invalid or unavailable" },
      { status: 400 }
    );
  }

  const recipientPhone = normalizeGhanaPhone(body.recipientPhone ?? "");
  if (!recipientPhone) {
    return NextResponse.json(
      { error: "Enter a valid 10-digit Ghana mobile number (e.g., 0244123456)" },
      { status: 400 }
    );
  }

  const customerEmail =
    body.customerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.customerEmail.trim())
      ? body.customerEmail.trim()
      : `${recipientPhone}@orders.swiftbundle.gh`;

  const amountPesewas = ghsToPesewas(bundle.priceGhs);
  const reference = `BND_${bundle.network}_${Date.now()}_${crypto
    .randomBytes(4)
    .toString("hex")}`;

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(req.url).origin;

  try {
    await pool.query(
      `
      INSERT INTO bundle_orders (
        paystack_reference,
        network,
        bundle_sku,
        bundle_label,
        data_gb,
        recipient_phone,
        customer_email,
        amount_pesewas,
        status,
        status_note
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING_PAYMENT', 'Awaiting Paystack MoMo approval')
      ON CONFLICT (paystack_reference) DO NOTHING
      `,
      [
        reference,
        bundle.network,
        bundle.sku,
        bundle.label,
        bundle.dataGb,
        recipientPhone,
        customerEmail,
        amountPesewas,
      ]
    );

    const metadata = {
      order_type: "DATA_BUNDLE",
      network: bundle.network,
      bundle_sku: bundle.sku,
      bundle_label: bundle.label,
      data_gb: bundle.dataGb,
      recipient_phone: recipientPhone,
      expected_amount_pesewas: amountPesewas,
    };

    const paystackRes = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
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
          callback_url: `${siteUrl}/order/status?reference=${encodeURIComponent(
            reference
          )}`,
          metadata: JSON.stringify(metadata),
        }),
      }
    );

    const paystackJson = await paystackRes.json();
    if (!paystackRes.ok || !paystackJson.status || !paystackJson.data) {
      return NextResponse.json(
        { error: paystackJson.message ?? "Failed to initialize checkout" },
        { status: 502 }
      );
    }

    return NextResponse.json({
      reference: paystackJson.data.reference,
      authorizationUrl: paystackJson.data.authorization_url,
    });
  } catch (err) {
    console.error("Checkout initialize error:", err);
    return NextResponse.json(
      { error: "Unable to initialize payment" },
      { status: 500 }
    );
  }
}
