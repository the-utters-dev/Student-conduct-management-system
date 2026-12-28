import { createFileRoute } from "@tanstack/react-router";
import {
  flutterwaveSuccessPayload,
  stripeSuccessPayload,
  verifyFlutterwaveWebhook,
  verifyStripeWebhook,
} from "@/lib/payment-gateway";
import { applyPaidBillingIntent } from "@/lib/billing.functions";

export const Route = createFileRoute("/api/webhooks/$provider")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const rawBody = await request.text();
        const provider = params.provider;
        let payload: any;
        try {
          payload = JSON.parse(rawBody || "{}");
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        let verified = false;
        let event: {
          eventKey: string;
          eventType: string;
          paid: boolean;
          reference: string;
          providerIntentId?: string;
        };
        if (provider === "flutterwave") {
          verified = verifyFlutterwaveWebhook(
            rawBody,
            request.headers.get("verif-hash"),
          );
          const result = flutterwaveSuccessPayload(payload);
          event = {
            eventKey: result.eventKey,
            eventType: result.eventType,
            paid: result.paid,
            reference: result.reference,
            ...(result.providerIntentId ? { providerIntentId: result.providerIntentId } : {}),
          };
        } else if (provider === "stripe") {
          verified = verifyStripeWebhook(rawBody, request.headers.get("stripe-signature"));
          const result = stripeSuccessPayload(payload);
          event = {
            eventKey: result.eventKey,
            eventType: result.eventType,
            paid: result.paid,
            reference: result.reference,
            ...(result.providerIntentId ? { providerIntentId: result.providerIntentId } : {}),
          };
        } else {
          return new Response("Unsupported provider", { status: 404 });
        }
        if (!verified) return new Response("Signature verification failed", { status: 401 });
        if (!event.eventKey) return new Response("Missing event key", { status: 400 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any;
        const intentKey = event.reference;
        let schoolId: string | null =
          payload?.data?.meta?.school_id ??
          payload?.data?.object?.metadata?.school_id ??
          null;

        if (!schoolId && intentKey) {
          const { data: intent } = await admin
            .from("payment_intents")
            .select("school_id")
            .eq("provider", provider)
            .eq("intent_key", intentKey)
            .maybeSingle();
          schoolId = intent?.school_id ?? null;
        }

        const { data: existingEvent, error: eventError } = await admin
          .from("webhook_events")
          .insert({
            school_id: schoolId,
            provider: provider as "flutterwave" | "stripe",
            event_key: event.eventKey,
            event_type: event.eventType,
            payload,
          })
          .select("id")
          .maybeSingle();
        if (eventError?.code === "23505" || (!existingEvent && eventError)) {
          return new Response(JSON.stringify({ received: true, duplicate: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (eventError) return new Response("Webhook storage failed", { status: 500 });

        if (!event.paid) {
          await admin.from("webhook_events").update({
            processed: true,
            processed_at: new Date().toISOString(),
          }).eq("id", existingEvent.id);
          return new Response(JSON.stringify({ received: true, paid: false }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }

        try {
          await applyPaidBillingIntent({
            admin,
            intentKey,
            provider,
            reference: event.reference,
            ...(event.providerIntentId ? { providerIntentId: event.providerIntentId } : {}),
          });
          await admin.from("webhook_events").update({
            processed: true,
            processed_at: new Date().toISOString(),
          }).eq("id", existingEvent.id);
          return new Response(JSON.stringify({ received: true, processed: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        } catch (error) {
          await admin.from("webhook_events").update({
            processing_error: (error as Error).message,
          }).eq("id", existingEvent.id);
          return new Response("Payment processing failed", { status: 500 });
        }
      },
    },
  },
});
