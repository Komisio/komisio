export const portalFixture = {
  id: 'bpc_synthetic000000',
  metadata: { service: 'komisio', role: 'store_portal_v1' },
  active: true,
  is_default: false,
  livemode: false,
  login_page: { enabled: false },
  features: {
    customer_update: { enabled: true, allowed_updates: ['tax_id', 'address'] },
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    subscription_cancel: {
      enabled: true,
      mode: 'at_period_end',
      proration_behavior: 'none',
    },
    subscription_update: { enabled: false },
    subscription_pause: { enabled: false },
  },
}
