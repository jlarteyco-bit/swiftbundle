"use client";

import React, { useEffect, useState } from "react";
import {
  BUNDLE_CATALOG,
  BundlePlan,
  detectPrefixNetwork,
  NetworkCode,
  normalizeGhanaPhone,
} from "@/lib/bundleCatalog";

interface WalletTx {
  id: string;
  entryType: string;
  amountGhs: string;
  balanceAfterGhs: string;
  reference: string;
  note: string | null;
  createdAt: string;
}

interface WalletState {
  exists: boolean;
  walletPhone: string;
  walletPhoneMasked: string;
  balanceGhs: string;
  transactions: WalletTx[];
}

const ALL_BUNDLES = Object.values(BUNDLE_CATALOG).filter((b) => b.active);

export default function SwiftBundleHomePage() {
  const [network, setNetwork] = useState<NetworkCode>("MTN");
  const [selectedSku, setSelectedSku] = useState<string>("MTN_NON_EXP_5GB");
  const [recipientPhone, setRecipientPhone] = useState<string>("");
  const [customerEmail, setCustomerEmail] = useState<string>("");
  const [paymentMethod, setPaymentMethod] = useState<"PAYSTACK" | "WALLET">("PAYSTACK");

  const [walletPhoneInput, setWalletPhoneInput] = useState<string>("");
  const [topupAmountGhs, setTopupAmountGhs] = useState<string>("50");
  const [walletData, setWalletData] = useState<WalletState | null>(null);
  const [loadingWallet, setLoadingWallet] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [topupSubmitting, setTopupSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const filteredBundles = ALL_BUNDLES.filter((b) => b.network === network);
  const activeBundle: BundlePlan =
    BUNDLE_CATALOG[selectedSku] && BUNDLE_CATALOG[selectedSku].network === network
      ? BUNDLE_CATALOG[selectedSku]
      : filteredBundles[0];

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wp = params.get("walletPhone");
    const tr = params.get("topupRef");
    if (wp) {
      const norm = normalizeGhanaPhone(wp);
      if (norm) {
        setWalletPhoneInput(norm);
        void loadWallet(norm);
      }
    }
    if (tr) {
      setStatusBanner(
        `Top-up reference ${tr} returned from Paystack. Refreshing wallet balance...`
      );
    }
  }, []);

  function handleNetworkSelect(net: NetworkCode) {
    setNetwork(net);
    const firstForNet = ALL_BUNDLES.find((b) => b.network === net);
    if (firstForNet) {
      setSelectedSku(firstForNet.sku);
    }
    setErrorMsg(null);
  }

  function handlePhoneChange(val: string) {
    setRecipientPhone(val);
    const norm = normalizeGhanaPhone(val);
    if (norm) {
      const detected = detectPrefixNetwork(norm);
      if (detected && detected !== network) {
        setNetwork(detected);
        const firstForNet = ALL_BUNDLES.find((b) => b.network === detected);
        if (firstForNet) setSelectedSku(firstForNet.sku);
      }
    }
  }

  async function loadWallet(rawPhone?: string) {
    const norm = normalizeGhanaPhone(rawPhone ?? walletPhoneInput);
    if (!norm) {
      setErrorMsg("Enter a valid 10-digit Ghana number for your wallet.");
      return;
    }
    setLoadingWallet(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/wallet/${encodeURIComponent(norm)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error ?? "Could not fetch wallet");
      } else {
        setWalletData(json);
      }
    } catch {
      setErrorMsg("Network error while loading wallet.");
    } finally {
      setLoadingWallet(false);
    }
  }

  async function handleBundleCheckout(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusBanner(null);

    const normRecipient = normalizeGhanaPhone(recipientPhone);
    if (!normRecipient) {
      setErrorMsg("Enter a valid 10-digit Ghana recipient phone number (e.g. 0244123456).");
      return;
    }

    setSubmitting(true);
    try {
      if (paymentMethod === "WALLET") {
        const normWallet = normalizeGhanaPhone(walletPhoneInput || recipientPhone);
        if (!normWallet) {
          setErrorMsg("Enter a valid 10-digit wallet phone number.");
          setSubmitting(false);
          return;
        }

        const res = await fetch("/api/checkout/wallet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            walletPhone: normWallet,
            recipientPhone: normRecipient,
            bundleSku: activeBundle.sku,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          setErrorMsg(json.error ?? "Wallet checkout failed");
          setSubmitting(false);
          return;
        }

        await loadWallet(normWallet);
        window.location.href = `/order/status?reference=${encodeURIComponent(
          json.reference
        )}`;
        return;
      }

      const res = await fetch("/api/checkout/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bundleSku: activeBundle.sku,
          recipientPhone: normRecipient,
          customerEmail: customerEmail.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.authorizationUrl) {
        setErrorMsg(json.error ?? "Unable to start Paystack checkout");
        setSubmitting(false);
        return;
      }

      window.location.href = json.authorizationUrl;
    } catch {
      setErrorMsg("Network error during checkout.");
      setSubmitting(false);
    }
  }

  async function handleWalletTopup(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    const normWallet = normalizeGhanaPhone(walletPhoneInput);
    if (!normWallet) {
      setErrorMsg("Enter a valid 10-digit Ghana phone number to top up.");
      return;
    }

    setTopupSubmitting(true);
    try {
      const res = await fetch("/api/wallet/topup/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletPhone: normWallet,
          amountGhs: Number(topupAmountGhs),
          customerEmail: customerEmail.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.authorizationUrl) {
        setErrorMsg(json.error ?? "Unable to start wallet top-up");
        setTopupSubmitting(false);
        return;
      }

      window.location.href = json.authorizationUrl;
    } catch {
      setErrorMsg("Network error starting wallet top-up.");
      setTopupSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 px-4 py-10">
      <div className="max-w-5xl mx-auto space-y-8">
        <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-slate-800 pb-6">
          <div>
            <p className="text-xs uppercase tracking-widest text-amber-400 font-semibold">
              Ghana Automated Data Desk
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-white">
              SwiftBundle GH
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              Instant MTN, Telecel, and AT bundles via MoMo, card, or customer wallet.
            </p>
          </div>
          <a
            href="/order/status"
            className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800"
          >
            Track Order Status
          </a>
        </header>

        {statusBanner && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            {statusBanner}
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <section className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold text-white">1. Choose Network & Bundle</h2>
              <div className="flex gap-2">
                {(["MTN", "TELECEL", "AT"] as NetworkCode[]).map((net) => (
                  <button
                    key={net}
                    type="button"
                    onClick={() => handleNetworkSelect(net)}
                    className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition ${
                      network === net
                        ? "bg-amber-400 text-slate-950"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    {net}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filteredBundles.map((plan) => {
                const selected = activeBundle?.sku === plan.sku;
                return (
                  <button
                    key={plan.sku}
                    type="button"
                    onClick={() => setSelectedSku(plan.sku)}
                    className={`text-left rounded-xl border p-4 transition ${
                      selected
                        ? "border-amber-400 bg-amber-400/10"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-baseline justify-between">
                      <span className="font-semibold text-white">{plan.label}</span>
                      <span className="text-base font-bold text-amber-400">
                        GHS {plan.priceGhs.toFixed(2)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-1">{plan.validity}</p>
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleBundleCheckout} className="space-y-4 border-t border-slate-800 pt-5">
              <h3 className="text-lg font-semibold text-white">2. Recipient & Payment</h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Recipient Ghana Number
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="0244123456"
                    value={recipientPhone}
                    onChange={(e) => handlePhoneChange(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Receipt Email (Optional)
                  </label>
                  <input
                    type="email"
                    placeholder="you@example.com"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setPaymentMethod("PAYSTACK")}
                  className={`rounded-xl border p-3 text-left ${
                    paymentMethod === "PAYSTACK"
                      ? "border-amber-400 bg-amber-400/10"
                      : "border-slate-800 bg-slate-950"
                  }`}
                >
                  <div className="text-sm font-semibold text-white">MoMo / Card</div>
                  <div className="text-xs text-slate-400">Paystack instant checkout</div>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod("WALLET")}
                  className={`rounded-xl border p-3 text-left ${
                    paymentMethod === "WALLET"
                      ? "border-amber-400 bg-amber-400/10"
                      : "border-slate-800 bg-slate-950"
                  }`}
                >
                  <div className="text-sm font-semibold text-white">Wallet Balance</div>
                  <div className="text-xs text-slate-400">Instant debit from wallet</div>
                </button>
              </div>

              {paymentMethod === "WALLET" && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Wallet Phone Number
                  </label>
                  <input
                    type="tel"
                    placeholder="Defaults to recipient number if blank"
                    value={walletPhoneInput}
                    onChange={(e) => setWalletPhoneInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {submitting
                  ? "Processing..."
                  : `Pay GHS ${activeBundle?.priceGhs.toFixed(2) ?? "0.00"} for ${
                      activeBundle?.label ?? ""
                    }`}
              </button>
            </form>
          </section>

          <aside className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-5 h-fit">
            <h2 className="text-xl font-semibold text-white">Customer Wallet</h2>

            <div className="flex gap-2">
              <input
                type="tel"
                placeholder="0244123456"
                value={walletPhoneInput}
                onChange={(e) => setWalletPhoneInput(e.target.value)}
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void loadWallet()}
                disabled={loadingWallet}
                className="rounded-lg bg-slate-800 px-3.5 py-2 text-sm font-semibold text-white hover:bg-slate-700"
              >
                {loadingWallet ? "..." : "Check"}
              </button>
            </div>

            {walletData && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-slate-400">
                    Balance ({walletData.walletPhoneMasked})
                  </span>
                  <span className="text-2xl font-bold text-emerald-400">
                    GHS {walletData.balanceGhs}
                  </span>
                </div>

                {walletData.transactions.length > 0 && (
                  <div className="border-t border-slate-800 pt-2.5 space-y-2 max-h-48 overflow-y-auto">
                    {walletData.transactions.map((tx) => (
                      <div
                        key={tx.id}
                        className="flex items-center justify-between text-xs border-b border-slate-900 pb-1.5"
                      >
                        <div>
                          <div className="font-medium text-slate-200">{tx.entryType}</div>
                          <div className="text-slate-500">{tx.note ?? tx.reference}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold text-slate-200">
                            GHS {tx.amountGhs}
                          </div>
                          <div className="text-slate-500">Bal: {tx.balanceAfterGhs}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleWalletTopup} className="space-y-3 border-t border-slate-800 pt-4">
              <div className="text-sm font-semibold text-white">Top Up Wallet (GHS)</div>
              <input
                type="number"
                min={10}
                max={5000}
                step="0.01"
                value={topupAmountGhs}
                onChange={(e) => setTopupAmountGhs(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={topupSubmitting}
                className="w-full rounded-lg bg-emerald-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {topupSubmitting ? "Starting..." : "Top Up via Paystack"}
              </button>
            </form>
          </aside>
        </div>
      </div>
    </main>
  );
}
