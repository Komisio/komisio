import { platformPageMetadata } from '@/lib/platform/page-metadata'
import { requirePlatform } from '@/lib/platform/context'
import { dictionary } from '@/lib/i18n'
import { AccountForm, PasswordForm } from '@/components/platform/account-form'
import { authenticators } from '@/lib/platform/authenticators'
import { MfaForm } from '@/components/auth/mfa-form'
import { SignOut } from '@/components/platform/sign-out'
import { NavigationLink as Link } from '@/components/platform/navigation-warning'
import { readMarketingConsent } from '@/lib/engine/marketing-consent'
import { marketingConsentEnabled } from '@/lib/platform/marketing-consent'
import { MarketingConsentForm } from '@/components/platform/marketing-consent-form'
import './account.css'
export default async function Account() {
  const ctx = await requirePlatform(false)
  const d = dictionary(ctx.locale)
  const factors = authenticators(ctx.user)
  const marketing = await readMarketingConsent(ctx.client)
  const marketingEnabled = marketingConsentEnabled()
  return (
    <div className="account-page">
      <div className="page-heading">
        <h1>{d.account}</h1>
        <p>{d.accountIntro}</p>
      </div>
      <div className="settings-grid">
        <section className="card">
          <h2>{d.profile}</h2>
          <AccountForm
            d={d}
            name={ctx.profile?.display_name ?? ''}
            email={ctx.user.email ?? ''}
            locale={ctx.locale}
          />
        </section>
        <div className="stack">
          {(marketingEnabled || marketing.consented) && (
            <section className="card">
              <h2>{d.marketingConsentHeading}</h2>
              <MarketingConsentForm
                key={String(marketing.consented)}
                d={d}
                consented={marketing.consented}
                enabled={marketingEnabled}
              />
            </section>
          )}
          <section className="card">
            <h2>{d.passwordChange}</h2>
            <PasswordForm d={d} />
          </section>
          <section className="card">
            <h2>{d.mfa}</h2>
            <MfaForm
              d={d}
              key={[ctx.user.id, ...factors].join(':')}
              userId={ctx.user.id}
              factors={factors}
              allowBackup={process.env.KOMISIO_MFA_BACKUP_ENROLLMENT === 'true'}
              enroll
            />
          </section>
        </div>
      </div>
      {ctx.active && (
        <div className="mobile-only row" style={{ marginTop: 24 }}>
          <Link href="/onboarding" className="text-link">
            {d.newTenant}
          </Link>
          <SignOut d={d} />
        </div>
      )}
    </div>
  )
}

export const generateMetadata = () => platformPageMetadata((d) => d.account)
