import { Brand } from '@/components/platform/brand'
import { VerifyEmail } from '@/components/auth/verify-email'
import { requestLocale } from '@/lib/platform/request-locale'
import { dictionary } from '@/lib/i18n'

export default async function Verify() {
  const d = dictionary(await requestLocale())
  return (
    <main className="onboarding">
      <Brand />
      <p role="status">{d.loading}</p>
      <VerifyEmail />
      <noscript>{d.callbackError}</noscript>
    </main>
  )
}
