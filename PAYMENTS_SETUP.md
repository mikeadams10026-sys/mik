# Complant AI — customer payment setup

Complant AI uses Paystack hosted checkout for one-time plan purchases in Ghana cedis.

## Plan prices

- Premium: GH₵700
- VIP 1: GH₵700
- VIP 2: GH₵700
- VIP 3: GH₵70,000

The server stores all prices in code. The browser cannot submit a different amount. Free is not a paid checkout option. Verified Ona Wahab owner sessions bypass checkout.

## Required Render environment variables

Add these to the Render service named `mik`:

1. `PAYSTACK_SECRET_KEY` — your Paystack **test** secret key initially (`sk_test_...`). Never put this in GitHub or in the browser.
2. `DATABASE_URL` — the connection string for the Render PostgreSQL database used to keep the payment ledger.
3. `PUBLIC_APP_URL` — `https://mik-1-10yg.onrender.com`

The service uses the PostgreSQL `pg` driver and creates a `complant_payments` table automatically when the first checkout is started. Use the database's Internal Database URL when the database and service are in the same Render region. If your database provider requires SSL, the default connection enables TLS; set `DATABASE_SSL=disable` only when your database explicitly requires a non-TLS connection.

## Paystack dashboard

Set the webhook URL to:

`https://mik-1-10yg.onrender.com/api/paystack/webhook`

Enable the payment methods available to your Paystack Ghana account. Paystack hosted checkout displays the methods supported by the account and transaction.

## Customer checkout flow

1. The customer chooses a paid plan and enters an email address.
2. Complant AI creates the transaction on the server using the fixed plan price and `GHS`.
3. The customer is redirected to Paystack's hosted checkout.
4. The callback and webhook verify the transaction with Paystack. The webhook signature is checked using the Paystack secret key.
5. Complant AI records a purchase as successful only when the reference, amount, currency, and customer email match the pending order.
6. A signed, HttpOnly browser session is issued for the verified purchase.

The payment is a one-time charge; no recurring charge is created. A purchase is linked to the browser that completes checkout. Customer accounts and cross-device purchase restoration are not implemented yet. The payment ledger is retained in PostgreSQL.

## Test before going live

1. Use the Paystack test secret key first.
2. Deploy the latest GitHub commit.
3. Confirm that Render has both `PAYSTACK_SECRET_KEY` and `DATABASE_URL`.
4. Configure the webhook URL above in Paystack.
5. Complete a test checkout and confirm the selected plan is shown as active after returning to Complant AI.
6. Only after successful testing and Paystack account approval should you replace the test key with a live secret key.

Never send your secret key in this chat, put it in GitHub, or paste it into the website's frontend.
