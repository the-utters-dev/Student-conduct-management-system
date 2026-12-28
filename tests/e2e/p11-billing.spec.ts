import { test, expect } from "@playwright/test";
import {
  countdownFromLedger,
  deductCredit,
  getGraceMode,
  planUsdAmount,
  prorateUpgrade,
  webhookDedupeKey,
} from "../../src/lib/billing";
import { convertUsdToBilling } from "../../src/lib/fx";
import { verifyStripeWebhook } from "../../src/lib/payment-gateway";
import { createHmac } from "node:crypto";

test("P11 webhook event dedupe key is provider scoped", () => {
  expect(webhookDedupeKey("stripe", "evt_123")).toBe("stripe:evt_123");
  expect(webhookDedupeKey("flutterwave", "evt_123")).toBe("flutterwave:evt_123");
  expect(webhookDedupeKey("stripe", "evt_123")).not.toBe(webhookDedupeKey("flutterwave", "evt_123"));
});

test("P11 Stripe webhook signature verification rejects tampering", () => {
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  const timestamp = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify({ id: "evt_test", type: "checkout.session.completed" });
  const valid = createHmac("sha256", "whsec_test").update(`${timestamp}.${raw}`).digest("hex");
  expect(verifyStripeWebhook(raw, `t=${timestamp},v1=${valid}`)).toBe(true);
  expect(verifyStripeWebhook(`${raw} `, `t=${timestamp},v1=${valid}`)).toBe(false);
});

test("P11 FX rounding is deterministic", () => {
  expect(convertUsdToBilling(5, "RWF", 1450)).toBe(7250);
  expect(convertUsdToBilling(5, "USD", 1)).toBe(5);
  expect(convertUsdToBilling(5, "EUR", 0.92)).toBe(4.6);
});

test("P11 plan pricing and shorter-to-longer proration", () => {
  expect(planUsdAmount(1)).toBe(5);
  expect(planUsdAmount(6)).toBe(28.5);
  expect(planUsdAmount(12)).toBe(54);
  const result = prorateUpgrade({
    fromMonths: 1,
    toMonths: 6,
    cycleStartedAt: "2026-01-01T00:00:00.000Z",
    now: new Date("2026-01-16T00:00:00.000Z"),
  });
  expect(result.remainingCycleUsd).toBe(2.5);
  expect(result.proratedUsd).toBe(26);
});

test("P11 grace mode and countdown depletion", () => {
  const now = new Date("2026-01-10T12:00:00.000Z");
  expect(getGraceMode({ paidUntil: "2026-01-15", now })).toBe("warning");
  expect(getGraceMode({ paidUntil: "2026-01-10", now })).toBe("warning");
  expect(getGraceMode({ paidUntil: "2026-01-09", now })).toBe("grace");
  expect(getGraceMode({ paidUntil: "2025-12-20", now })).toBe("read_only");

  expect(deductCredit({ balanceUsd: 5, elapsedDays: 30 }).balanceUsd).toBe(0);
  expect(deductCredit({ balanceUsd: 5, elapsedDays: 30 }).remainingDays).toBe(0);
  expect(countdownFromLedger({
    balanceUsd: 2.5,
    paidUntil: "2026-02-01",
    now,
  }).remainingDays).toBe(15);
});
