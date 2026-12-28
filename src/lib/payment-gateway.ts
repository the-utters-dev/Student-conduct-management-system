import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyFlutterwaveWebhook(rawBody: string, verifHash: string | null) {
  const secret = process.env["FLUTTERWAVE_WEBHOOK_SECRET"];
  if (!secret || !verifHash) return false;
  const left = Buffer.from(secret);
  const right = Buffer.from(verifHash);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyStripeWebhook(rawBody: string, signature: string | null) {
  const secret = process.env["STRIPE_WEBHOOK_SECRET"];
  if (!secret || !signature) return false;
  const parts = signature.split(",").reduce<Record<string, string>>((values, part) => {
    const [key, value] = part.split("=", 2);
    if (key && value) values[key] = value;
    return values;
  }, {});
  const timestamp = Number(parts["t"]);
  const sentSignature = parts["v1"];
  if (!timestamp || !sentSignature) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const left = Buffer.from(expected);
  const right = Buffer.from(sentSignature);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function flutterwaveSuccessPayload(payload: any) {
  const data = payload?.data ?? payload;
  return {
    eventKey: String(data?.id ?? data?.tx_ref ?? ""),
    eventType: String(payload?.event ?? "charge.completed"),
    paid: data?.status === "successful",
    reference: String(data?.tx_ref ?? data?.txRef ?? ""),
    providerIntentId: data?.flw_ref ? String(data.flw_ref) : undefined,
  };
}

export function stripeSuccessPayload(payload: any) {
  return {
    eventKey: String(payload?.id ?? ""),
    eventType: String(payload?.type ?? ""),
    paid: payload?.type === "checkout.session.completed"
      && payload?.data?.object?.payment_status === "paid",
    reference: String(payload?.data?.object?.client_reference_id ?? payload?.data?.object?.metadata?.intent_key ?? ""),
    providerIntentId: String(payload?.data?.object?.id ?? ""),
  };
}
