export type NetworkCode = "MTN" | "TELECEL" | "AT";

export interface BundlePlan {
  sku: string;
  network: NetworkCode;
  label: string;
  validity: string;
  dataGb: number;
  priceGhs: number;
  active: boolean;
}

export const BUNDLE_CATALOG: Record<string, BundlePlan> = {
  MTN_NON_EXP_1GB: {
    sku: "MTN_NON_EXP_1GB",
    network: "MTN",
    label: "1GB Non-Expiry",
    validity: "Non-Expiry / AFA",
    dataGb: 1,
    priceGhs: 5.0,
    active: true,
  },
  MTN_NON_EXP_5GB: {
    sku: "MTN_NON_EXP_5GB",
    network: "MTN",
    label: "5GB Non-Expiry",
    validity: "Non-Expiry / AFA",
    dataGb: 5,
    priceGhs: 24.5,
    active: true,
  },
  MTN_NON_EXP_10GB: {
    sku: "MTN_NON_EXP_10GB",
    network: "MTN",
    label: "10GB Non-Expiry",
    validity: "Non-Expiry / AFA",
    dataGb: 10,
    priceGhs: 48.0,
    active: true,
  },
  TELECEL_60D_5GB: {
    sku: "TELECEL_60D_5GB",
    network: "TELECEL",
    label: "5GB Group Share",
    validity: "60-Day Validity",
    dataGb: 5,
    priceGhs: 23.0,
    active: true,
  },
  TELECEL_60D_15GB: {
    sku: "TELECEL_60D_15GB",
    network: "TELECEL",
    label: "15GB Group Share",
    validity: "60-Day Validity",
    dataGb: 15,
    priceGhs: 64.0,
    active: true,
  },
  AT_60D_5GB: {
    sku: "AT_60D_5GB",
    network: "AT",
    label: "5GB iShare",
    validity: "60-Day Validity",
    dataGb: 5,
    priceGhs: 20.5,
    active: true,
  },
  AT_60D_20GB: {
    sku: "AT_60D_20GB",
    network: "AT",
    label: "20GB BigTime",
    validity: "60-Day Validity",
    dataGb: 20,
    priceGhs: 78.0,
    active: true,
  },
};

export function normalizeGhanaPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  let local10 = "";

  if (/^0\d{9}$/.test(digits)) {
    local10 = digits;
  } else if (/^233\d{9}$/.test(digits)) {
    local10 = `0${digits.slice(3)}`;
  } else {
    return null;
  }

  if (!/^0(20|23|24|25|26|27|28|50|53|54|55|56|57|59)\d{7}$/.test(local10)) {
    return null;
  }

  return local10;
}

export function detectPrefixNetwork(phone10: string): NetworkCode | null {
  if (!/^0\d{9}$/.test(phone10)) return null;
  const prefix = phone10.slice(0, 3);
  if (["024", "054", "055", "059", "025", "053"].includes(prefix)) return "MTN";
  if (["020", "050"].includes(prefix)) return "TELECEL";
  if (["026", "027", "056", "057"].includes(prefix)) return "AT";
  return null;
}

export function maskGhanaPhone(phone10: string): string {
  if (!/^0\d{9}$/.test(phone10)) return "***";
  return `${phone10.slice(0, 3)} *** ${phone10.slice(6)}`;
}

export function ghsToPesewas(amountGhs: number): number {
  return Math.round(amountGhs * 100);
}
