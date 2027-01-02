import { requestLocale } from '@/lib/platform/request-locale'
import { publicPageMetadata } from '@/lib/platform/page-metadata'
import { redirect } from 'next/navigation'
import { serverClient } from '@/lib/supabase/server'
import { dictionary } from '@/lib/i18n'
import { MfaForm } from '@/components/auth/mfa-form'
import { authenticators } from '@/lib/platform/authenticators'
import { Brand } from '@/components/platform/brand'
export default async function Mfa({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const client = await serverClient()
  const {
    data: { user },
  } = await client.auth.getUser()
  if (!user) redirect('/login')
  const factors = authenticators(user)
  if (!factors.length) redirect('/')
  const d = dictionary(await requestLocale())
  return (
    <main className="onboarding">
      <Brand />
      <section className="card">
        <h1>{d.mfaLogin}</h1>
        <MfaForm
          key={factors.join(':')}
          d={d}
          userId={user.id}
          factors={factors}
          next={(await searchParams).next}
        />
      </section>
    </main>
  )
}

export const generateMetadata = () => publicPageMetadata((d) => d.mfaLogin)
