import { allowsRecipient } from './email-allowlist'

export type SellerEmailDelivery =
  'sent' | 'manual' | 'restricted' | 'unconfirmed' | 'failed'

// Server-only transport for seller messages (P2 S18). Same rules as the
// invitation e-mail: an explicit transport switch, the deployment's allowlist
// (`*` for an open deployment, exact mailboxes otherwise), the host's daily cap
// enforced in SQL, and no logging of addresses or bodies.
export async function sendSellerEmail(
  input: { communicationId: string; to: string; subject: string; text: string },
  env: Record<string, string | undefined> = process.env,
): Promise<SellerEmailDelivery> {
  const delivery =
    env.SELLER_EMAIL_DELIVERY ?? env.INVITATION_EMAIL_DELIVERY ?? 'manual'
  if (delivery !== 'resend') return 'manual'
  const to = input.to.trim().toLowerCase()
  if (
    !allowsRecipient(
      env.SELLER_EMAIL_ALLOWLIST ?? env.INVITATION_EMAIL_ALLOWLIST,
      to,
    )
  )
    return 'restricted'
  const key = env.RESEND_API_KEY,
    from = env.SELLER_EMAIL_FROM ?? env.INVITATION_EMAIL_FROM
  if (!key || !from) return 'unconfirmed'
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `komisio-communication/${input.communicationId}`,
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: input.subject,
        text: input.text,
      }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    })
    if (!response.ok) return response.status >= 500 ? 'unconfirmed' : 'failed'
    const result = await response.json()
    return typeof result.id === 'string' && result.id ? 'sent' : 'unconfirmed'
  } catch {
    // A timeout may follow provider acceptance; never claim non-delivery.
    return 'unconfirmed'
  }
}

// Customer addresses are entered once by staff. Reusing the seller transport
// requires separate operator consent for this additional use.
export function saleSummaryMailAvailable() {
  const env = process.env
  return (
    env.KOMISIO_SALE_SUMMARY_EMAIL_ENABLED === 'true' &&
    (env.SELLER_EMAIL_DELIVERY ?? env.INVITATION_EMAIL_DELIVERY) === 'resend' &&
    !!env.RESEND_API_KEY &&
    !!(env.SELLER_EMAIL_FROM ?? env.INVITATION_EMAIL_FROM) &&
    !!(env.SELLER_EMAIL_ALLOWLIST ?? env.INVITATION_EMAIL_ALLOWLIST)?.trim()
  )
}

/** The provider message id when the send was accepted, for the log. */
export async function sendSellerEmailWithId(
  input: {
    communicationId: string
    to: string
    subject: string
    text: string
    saleSummaryPdf?: Uint8Array
    html?: string
    inlineImages?: { id: string; content: string }[]
  },
  env: Record<string, string | undefined> = process.env,
): Promise<{ status: SellerEmailDelivery; providerMessageId: string }> {
  const delivery =
    env.SELLER_EMAIL_DELIVERY ?? env.INVITATION_EMAIL_DELIVERY ?? 'manual'
  if (delivery !== 'resend')
    return { status: await sendSellerEmail(input, env), providerMessageId: '' }
  const to = input.to.trim().toLowerCase()
  if (
    !allowsRecipient(
      env.SELLER_EMAIL_ALLOWLIST ?? env.INVITATION_EMAIL_ALLOWLIST,
      to,
    )
  )
    return { status: 'restricted', providerMessageId: '' }
  const key = env.RESEND_API_KEY,
    from = env.SELLER_EMAIL_FROM ?? env.INVITATION_EMAIL_FROM
  if (!key || !from) return { status: 'unconfirmed', providerMessageId: '' }
  try {
    const send = () =>
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `komisio-communication/${input.communicationId}`,
        },
        body: JSON.stringify({
          from,
          to: [to],
          subject: input.subject,
          text: input.text,
          ...(input.saleSummaryPdf
            ? {
                attachments: [
                  {
                    filename: 'sale-summary.pdf',
                    content: Buffer.from(input.saleSummaryPdf).toString(
                      'base64',
                    ),
                    content_type: 'application/pdf',
                  },
                ],
              }
            : input.html
              ? {
                  html: input.html,
                  attachments: input.inlineImages?.map(({ id, content }) => ({
                    filename: id + '.png',
                    content,
                    content_type: 'image/png',
                    content_id: id,
                  })),
                }
              : {}),
        }),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      })
    let response = await send()
    // Limit retries to an explicit short throttle, always with the same key.
    if (input.html && response.status === 429) {
      const seconds = Number(response.headers.get('retry-after') ?? 1)
      if (seconds >= 0 && seconds <= 2) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(1000, seconds * 1000)),
        )
        response = await send()
      }
    }
    if (!response.ok)
      return {
        status: response.status >= 500 ? 'unconfirmed' : 'failed',
        providerMessageId: '',
      }
    const result = await response.json()
    return typeof result.id === 'string' && result.id
      ? { status: 'sent', providerMessageId: result.id.slice(0, 200) }
      : { status: 'unconfirmed', providerMessageId: '' }
  } catch {
    return { status: 'unconfirmed', providerMessageId: '' }
  }
}
