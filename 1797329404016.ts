import crypto from "crypto";
import { NetworkCode } from "@/lib/bundleCatalog";

const TOLERANCE_SECONDS = 300;

export function verifyPaystackWebhook(
  rawBody: Buffer,
  paystackSignatureHeader: string | null,
  legacySignatureHeader: string | null,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  const signingSecret = process.env.PAYSTACK_WEBHOOK_SECRET;

  if (signingSecret && paystackSignatureHeader) {
    let timestamp: number | null = null;
    const v1Signatures: string[] = [];

    for (const part of paystackSignatureHeader.split(",")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();

      if (key === "t" && /^\d+$/.test(val)) {
        timestamp = Number(val);
      } else if (key === "v1") {
        const colonIdx = val.indexOf(":");
        v1Signatures.push(colonIdx !== -1 ? val.slice(colonIdx + 1) : val);
      }
    }

    if (timestamp === null || v1Signatures.length === 0) return false;
    if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false;

    const expected = crypto
      .createHmac("sha512", signingSecret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest();

    return v1Signatures.some((sigHex) => {
      if (!/^[0-9a-f]{128}$/.test(sigHex)) return false;
      const actual = Buffer.from(sigHex, "hex");
      return actual.length === expected.length && crypto.timingSafeEqual(expected, actual);
    });
  }

  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey || !legacySignatureHeader) return false;

  const expectedHex = crypto
    .createHmac("sha512", secretKey)
    .update(rawBody)
    .digest("hex");

  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const actualBuf = Buffer.from(legacySignatureHeader.trim(), "utf8");

  return (
    actualBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export async function verifyPaystackTransaction(reference: string) {
  const res = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
      },
      cache: "no-store",
    }
  );

  if (!res.ok) {
    throw new Error(`Paystack verify failed with HTTP ${res.status}`);
  }

  const json = await res.json();
  return json.data;
}

export async function dispatchWholesaleBundle(params: {
  reference: string;
  network: NetworkCode;
  phone: string;
  bundleSku: string;
}) {
  const res = await fetch(process.env.WHOLESALE_API_URL!, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.WHOLESALE_API_KEY}`,
      "Idempotency-Key": params.reference,
    },
    body: JSON.stringify({
      client_reference: params.reference,
      network: params.network,
      recipient: params.phone,
      bundle_code: params.bundleSku,
    }),
    cache: "no-store",
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `Wholesale API error (${res.status}): ${JSON.stringify(payload)}`
    );
  }

  return payload as Record<string, unknown>;
}
