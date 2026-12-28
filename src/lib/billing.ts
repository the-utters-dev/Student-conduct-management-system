export type BillingPlanMonths = 1 | 6 | 12;
export type BillingProvider = "flutterwave" | "stripe";
export type BillingGraceMode = "active" | "warning" | "grace" | "read_only";

export function webhookDedupeKey(provider: BillingProvider, eventKey: string) {
  return `${provider}:${eventKey}`;
}

export const PLAN_MONTH_DISCOUNTS: Record<BillingPlanMonths, number> = {
  1: 0,
  6: 5,
  12: 10,
};

export function planUsdAmount(
  planMonths: BillingPlanMonths,
  discountPercent = PLAN_MONTH_DISCOUNTS[planMonths],
) {
  const normalizedDiscount = Math.min(100, Math.max(0, discountPercent));
  return Number((planMonths * 5 * (1 - normalizedDiscount / 100)).toFixed(6));
}

export function prorateUpgrade(params: {
  fromMonths: BillingPlanMonths;
  toMonths: BillingPlanMonths;
  cycleStartedAt: string;
  now?: Date;
  fromDiscountPercent?: number;
  toDiscountPercent?: number;
}) {
  if (params.toMonths <= params.fromMonths) {
    return {
      proratedUsd: 0,
      remainingCycleUsd: 0,
      fullNewPlanUsd: planUsdAmount(params.toMonths, params.toDiscountPercent),
    };
  }

  const start = new Date(params.cycleStartedAt);
  const now = params.now ?? new Date();
  const oldDays = params.fromMonths * 30;
  const elapsedDays = Math.max(0, Math.min(oldDays, (now.getTime() - start.getTime()) / 86400000));
  const remainingRatio = (oldDays - elapsedDays) / oldDays;
  const oldMonthlyUsd = planUsdAmount(params.fromMonths, params.fromDiscountPercent) / params.fromMonths;
  const remainingCycleUsd = oldMonthlyUsd * remainingRatio * params.fromMonths;
  const fullNewPlanUsd = planUsdAmount(params.toMonths, params.toDiscountPercent);
  const proratedUsd = Math.max(0, Number((fullNewPlanUsd - remainingCycleUsd).toFixed(6)));
  return { proratedUsd, remainingCycleUsd: Number(remainingCycleUsd.toFixed(6)), fullNewPlanUsd };
}

export function deductCredit(params: {
  balanceUsd: number;
  elapsedDays: number;
  monthlyUsd?: number;
}) {
  const usedUsd = Math.max(0, params.elapsedDays) * (params.monthlyUsd ?? 5) / 30;
  const balanceUsd = Math.max(0, params.balanceUsd - usedUsd);
  const remainingDays = (balanceUsd / (params.monthlyUsd ?? 5)) * 30;
  return {
    usedUsd: Number(usedUsd.toFixed(6)),
    balanceUsd: Number(balanceUsd.toFixed(6)),
    remainingDays: Number(remainingDays.toFixed(2)),
  };
}

export function getGraceMode(params: {
  paidUntil: string | null;
  now?: Date;
  readOnlyGraceDays?: number;
}) {
  const graceDays = params.readOnlyGraceDays ?? 7;
  if (!params.paidUntil) return "read_only" as BillingGraceMode;
  const now = params.now ?? new Date();
  const end = new Date(`${params.paidUntil.slice(0, 10)}T23:59:59.000Z`);
  const daysRemaining = (end.getTime() - now.getTime()) / 86400000;
  if (daysRemaining > 7) return "active";
  if (daysRemaining > 0) return "warning";
  const daysPastDue = -daysRemaining;
  return daysPastDue <= graceDays ? "grace" : "read_only";
}

export function countdownFromLedger(params: {
  balanceUsd: number;
  paidUntil: string | null;
  now?: Date;
  monthlyUsd?: number;
}) {
  const monthlyUsd = params.monthlyUsd ?? 5;
  const ledgerDays = (params.balanceUsd / monthlyUsd) * 30;
  let paidUntilDays = 0;
  if (params.paidUntil) {
    const end = new Date(`${params.paidUntil.slice(0, 10)}T23:59:59.000Z`);
    paidUntilDays = (end.getTime() - (params.now ?? new Date()).getTime()) / 86400000;
  }
  return {
    balanceUsd: Number(Math.max(0, params.balanceUsd).toFixed(6)),
    remainingDays: Number(Math.max(0, Math.min(ledgerDays, paidUntilDays)).toFixed(2)),
  };
}

export function csvReceipt(receipt: {
  receiptId: string;
  paidAt: string;
  schoolName: string;
  currency: string;
  billingAmount: number;
  usdAmount: number;
  fxRate: number;
  fxSource: string;
  provider: string;
  reference: string;
}) {
  const rows = [
    ["Field", "Value"],
    ["Receipt ID", receipt.receiptId],
    ["Paid at", receipt.paidAt],
    ["School", receipt.schoolName],
    ["Currency", receipt.currency],
    ["Billing amount", String(receipt.billingAmount)],
    ["USD amount", String(receipt.usdAmount)],
    ["FX rate", String(receipt.fxRate)],
    ["FX source", receipt.fxSource],
    ["Provider", receipt.provider],
    ["Reference", receipt.reference],
  ];
  return rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\r\n");
}

function pdfEscape(value: string) {
  return value.replace(/([\\()])/g, "\\$1").replace(/[^\x20-\x7E]/g, "?");
}

export function pdfReceipt(receipt: {
  receiptId: string;
  paidAt: string;
  schoolName: string;
  currency: string;
  billingAmount: number;
  usdAmount: number;
  fxRate: number;
  fxSource: string;
  provider: string;
  reference: string;
}) {
  const lines = [
    "SCDMS Subscription Receipt",
    `Receipt: ${receipt.receiptId}`,
    `Paid: ${receipt.paidAt}`,
    `School: ${receipt.schoolName}`,
    `Amount: ${receipt.billingAmount.toLocaleString()} ${receipt.currency}`,
    `USD value: $${receipt.usdAmount.toFixed(2)}`,
    `FX: 1 USD = ${receipt.fxRate} ${receipt.currency}`,
    `FX source: ${receipt.fxSource}`,
    `Provider: ${receipt.provider}`,
    `Reference: ${receipt.reference}`,
  ];
  const streamLines = [
    "BT",
    "/F1 12 Tf",
    "50 780 Td",
  ];
  lines.forEach((line, index) => {
    if (index > 0) streamLines.push("0 -22 Td");
    streamLines.push(`(${pdfEscape(line)}) Tj`);
  });
  streamLines.push("ET");
  const stream = streamLines.join("\n");
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj",
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object) => {
    offsets.push(pdf.length);
    pdf += `${object}\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}
