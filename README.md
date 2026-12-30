# School Harmony Hub

Build a School Conduct & Discipline Management System (SCDMS) dashboard layout using Tailwind CSS. It should have a clean sidebar navigation with links for Dashboard, Students, Conduct Actions, Reports, and Audit Logs. Include a top bar showing user profile info and role badge.

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/63ee469a-5d98-4703-b718-ec6a0efaf511).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Billing renewal configuration

Configure payment credentials only in the server environment; do not expose them through `VITE_*` variables:

- Flutterwave Mobile Money and Card: `FLUTTERWAVE_SECRET_KEY` and `FLUTTERWAVE_WEBHOOK_SECRET`.
- Stripe Card: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- Optional Manual / Bank Transfer instructions: `BANK_TRANSFER_INSTRUCTIONS`. When unset, School Directors are asked to contact the platform administrator. Access remains paused until a verified payment is recorded.

Point provider webhooks to `/api/webhooks/flutterwave` and `/api/webhooks/stripe`. After deploying this update, Wix should rerun the idempotent `supabase/p11-automated-billing.sql` script so the payment-method constraint accepts Flutterwave Card receipts.
