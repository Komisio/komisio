-- Leave historical ledger entries intact. An old receiver missing both
-- settlement fields must fail and retry against the upgraded receiver.
alter table public.ai_credit_events
 add constraint ai_credit_events_paid_receipt
 check (
   kind <> 'purchased' or (
     detail->>'paymentStatus' = 'paid'
     and detail->>'stripeCheckoutRef' ~ '^[0-9a-f]{64}$'
     and amount_ore = 10000
   ) is true
 ) not valid;
