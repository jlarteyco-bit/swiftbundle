"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface OrderStatusResponse {
  reference: string;
  network: string;
  bundleLabel: string;
  dataGb: number;
  recipientPhoneMasked: string;
  amountGhs: string;
  status: string;
  statusNote: string | null;
  resolutionMode: string | null;
  createdAt: string;
  paidAt: string | null;
  fulfilledAt: string | null;
  resolvedAt: string | null;
}

function OrderStatusContent() {
  const searchParams = useSearchParams();
  const initialRef = searchParams.get("reference") ?? "";

  const [referenceInput, setReferenceInput] = useState<string>(initialRef);
  const [order, setOrder] = useState<OrderStatusResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  async function fetchOrder(refToLookup: string) {
    const clean = refToLookup.trim();
    if (!clean) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(clean)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        setOrder(null);
        setErrorMsg(json.error ?? "Order not found");
      } else {
        setOrder(json);
      }
    } catch {
      setErrorMsg("Unable to load order status.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialRef) {
      setReferenceInput(initialRef);
      void fetchOrder(initialRef);
    }
  }, [initialRef]);

  useEffect(() => {
    if (!order) return;
    if (
      ["PENDING_PAYMENT", "PAID", "DISPATCHING", "PROCESSING", "FAILED_REFUND_PENDING"].includes(
        order.status
      )
    ) {
      const timer = setInterval(() => {
        void fetchOrder(order.reference);
      }, 5000);
      return () => clearInterval(timer);
    }
  }, [order]);

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    void fetchOrder(referenceInput);
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 px-4 py-10">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <h1 className="text-2xl font-bold text-white">Order Status</h1>
          <a href="/" className="text-sm text-amber-400 hover:underline">
            Back to Storefront
          </a>
        </div>

        <form onSubmit={handleSearch} className="flex gap-2">
          <input
            type="text"
            placeholder="Enter reference (e.g. BND_MTN_... or WLT_MTN_...)"
            value={referenceInput}
            onChange={(e) => setReferenceInput(e.target.value)}
            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="rounded-lg bg-amber-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300"
          >
            {loading ? "Checking..." : "Check"}
          </button>
        </form>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            {errorMsg}
          </div>
        )}

        {order && (
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono text-slate-400">{order.reference}</span>
              <span className="rounded-full bg-amber-400/15 border border-amber-400/40 px-3 py-1 text-xs font-semibold text-amber-300">
                {order.status}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-4 text-sm border-t border-slate-800 pt-4">
              <div>
                <dt className="text-slate-400 text-xs">Bundle</dt>
                <dd className="font-semibold text-white">
                  {order.network} · {order.bundleLabel}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400 text-xs">Amount</dt>
                <dd className="font-semibold text-amber-400">GHS {order.amountGhs}</dd>
              </div>
              <div>
                <dt className="text-slate-400 text-xs">Recipient</dt>
                <dd className="font-medium text-white">{order.recipientPhoneMasked}</dd>
              </div>
              <div>
                <dt className="text-slate-400 text-xs">Resolution</dt>
                <dd className="font-medium text-white">
                  {order.resolutionMode ?? "Standard Fulfillment"}
                </dd>
              </div>
            </dl>

            {order.statusNote && (
              <p className="text-xs text-slate-300 bg-slate-950 rounded-lg p-3 border border-slate-800">
                {order.statusNote}
              </p>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

export default function OrderStatusPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950 text-slate-400 p-8">Loading...</div>}>
      <OrderStatusContent />
    </Suspense>
  );
}
