'use client'
import { useBusyState } from '@/components/platform/work-activity'
import { useRef, useState } from 'react'
import { NavigationLink as Link, useUnsavedChanges } from './navigation-warning'
import { useRouter } from '@/components/platform/use-working-router'
import type { GuideCopy } from '@/lib/guide-copy'
import type { Dictionary } from '@/lib/i18n'
import {
  emptyGuide,
  guideOptions,
  guideSteps,
  pricingOptions,
  rentalOnly,
  type CurrentGuide,
  type GuideAnswers,
  type GuideKey,
} from '@/lib/engine/store-guide'
import type { GuideOptionHelp } from '@/lib/guide-option-help'
import { GuideOptionInfo } from './guide-option-info'
import './store-guide.css'

export function StoreGuide({
  tenantId,
  tenantName,
  initial,
  editable,
  c,
  help,
  routes,
  recovery,
  leaveWarning,
}: {
  tenantId: string
  tenantName: string
  initial: CurrentGuide
  editable: boolean
  c: GuideCopy
  help: GuideOptionHelp
  routes?: {
    agreement: string
    direct: string
    later: string
    purchases: string
    full: boolean
  }
  recovery: Pick<Dictionary['intake'], 'failed' | 'retry' | 'reload'>
  leaveWarning: string
}) {
  const router = useRouter()
  const [answers, setAnswers] = useState<GuideAnswers>(
    initial.answers ?? emptyGuide(),
  )
  const [step, setStep] = useState(
    initial.answers ? guideSteps(initial.answers).length : 0,
  )
  const [currentId, setCurrentId] = useState(initial.id)
  const [saved, setSaved] = useState(!!initial.id)
  const [busy, setBusy] = useBusyState(false)
  const [error, setError] = useState('')
  const request = useRef<{
    tenantId: string
    requestId: string
    expectedCurrentId: string | null
    answers: GuideAnswers
  } | null>(null)
  const running = useRef(false)
  const [locked, setLocked] = useState(false)
  const [needsReload, setNeedsReload] = useState(false)
  const [confirmedAnswers, setConfirmedAnswers] = useState(
    JSON.stringify(initial.answers ?? emptyGuide()),
  )
  const dirty = JSON.stringify(answers) !== confirmedAnswers
  useUnsavedChanges(editable && (dirty || locked) ? leaveWarning : null)
  const heading = useRef<HTMLHeadingElement>(null)
  const steps = guideSteps(answers)
  const summary = step >= steps.length || !editable
  const key = steps[Math.min(step, steps.length - 1)]
  const title = (k: GuideKey) =>
    k === 'agreement'
      ? help.agreementQuestion
      : k === 'pricing' && rentalOnly(answers)
        ? c.checkout
        : c[k]
  const labels: Record<GuideKey, Record<string, string>> = {
    agreement: help.agreementLabels,
    intake: {
      single: c.singleItem,
      bags: c.bags,
      owned: c.owned,
      new: c.new,
      pickup: c.pickup,
      space: c.space,
      other: c.other,
    },
    goods: {
      clothes: c.clothes,
      kids: c.kids,
      home: c.homeGoods,
      furniture: c.furniture,
      hobby: c.hobby,
      mixed: c.mixed,
      other: help.otherGoodsLabel,
    },
    pricing: {
      store: c.store,
      together: c.together,
      seller: c.seller,
      suggestion: c.suggestion,
      both: c.both,
      later: c.later,
    },
    period: {
      collect: c.collect,
      donate: c.donate,
      extend: c.extend,
      individual: c.individual,
      later: c.later,
    },
    pos: {
      zettle: 'PayPal POS',
      shopify: 'Shopify POS',
      other: c.other,
      later: c.later,
    },
    channels: {
      shop: c.shop,
      web: c.web,
      social: c.social,
      market: c.market,
      later: c.later,
    },
  }
  function move(to: number) {
    if (locked || needsReload) return
    setStep(to)
    setError('')
    request.current = null
    setTimeout(() => heading.current?.focus(), 0)
  }
  function choose(value: string) {
    if (locked || needsReload) return
    const multi = !['pricing', 'pos', 'agreement'].includes(key)
    let values = multi
      ? answers[key].includes(value)
        ? answers[key].filter((x) => x !== value)
        : [...answers[key], value]
      : [value]
    if (value === 'later' && values.includes(value)) values = ['later']
    else if (value !== 'later') values = values.filter((x) => x !== 'later')
    // Keep a stable canonical order for retries and version comparisons.
    values = guideOptions[key].filter((x) => values.includes(x))
    setAnswers({
      ...answers,
      [key]: values,
      ...(key === 'intake' ? { pricing: [], period: [] } : {}),
    })
    request.current = null
    setSaved(false)
    setError('')
  }
  async function save() {
    if (running.current || needsReload || saved) return
    running.current = true
    setBusy(true)
    setLocked(true)
    setError('')
    request.current ??= {
      tenantId,
      requestId: crypto.randomUUID(),
      expectedCurrentId: currentId,
      answers,
    }
    try {
      const response = await fetch('/api/store-guide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.current),
      })
      if (response.status >= 500) throw new Error('Unknown save outcome')
      const body = await response.json()
      if (!response.ok) {
        if (response.status === 400 && body?.error === 'INVALID_INPUT') {
          request.current = null
          setLocked(false)
        } else setNeedsReload(true)
        setError(
          body?.error === 'TENANT_CHANGED'
            ? c.tenantChanged
            : ['GUIDE_CHANGED', 'REQUEST_CONFLICT'].includes(body?.error)
              ? c.conflict
              : body?.error === 'AUTH_REQUIRED'
                ? c.auth
                : c.failed,
        )
        return
      }
      if (body?.id !== request.current.requestId)
        throw new Error('Unknown save outcome')
      setCurrentId(body.id)
      setConfirmedAnswers(JSON.stringify(request.current.answers))
      setSaved(true)
      request.current = null
      setLocked(false)
      router.refresh()
    } catch {
      setError(recovery.failed)
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return (
    <section className="store-guide" aria-label={c.start}>
      <p>
        {summary ? c.summary : `${c.step} ${step + 1} ${c.of} ${steps.length}`}
      </p>
      <progress
        aria-label={c.start}
        max={steps.length}
        value={summary ? steps.length : step}
      />
      <h1 ref={heading} tabIndex={-1}>
        {summary ? c.summary : title(key)}
      </h1>
      {!editable && <p>{c.readonly}</p>}
      {summary ? (
        <>
          <dl>
            {steps.map((k) => (
              <div className="guide-summary-row" key={k}>
                <dt>{title(k)}</dt>
                <dd>
                  {answers[k].map((v) => labels[k][v]).join(' · ') ||
                    (k === 'agreement' ? help.unanswered : c.later)}
                </dd>
              </div>
            ))}
          </dl>
          <p>{c.notice}</p>
        </>
      ) : (
        <>
          <p>
            {['pricing', 'pos', 'agreement'].includes(key) ? c.single : c.multi}
          </p>
          <fieldset
            disabled={busy || locked || needsReload}
            className="guide-options"
          >
            <legend className="sr-only">{title(key)}</legend>
            {(key === 'pricing'
              ? pricingOptions(answers)
              : guideOptions[key]
            ).map((value) => (
              <div
                key={`${key}:${value}`}
                className={`guide-option${answers[key].includes(value) ? ' selected' : ''}`}
              >
                <label>
                  <input
                    type={
                      ['pricing', 'pos', 'agreement'].includes(key)
                        ? 'radio'
                        : 'checkbox'
                    }
                    name={key}
                    checked={answers[key].includes(value)}
                    onChange={() => choose(value)}
                  />
                  <span>{labels[key][value]}</span>
                </label>
                <GuideOptionInfo
                  label={`${help.label} ${labels[key][value]}`}
                  text={
                    (key === 'pricing' && rentalOnly(answers)
                      ? (help.checkout as Record<string, string>)
                      : (help.descriptions[key] as Record<string, string>))[
                      value
                    ]
                  }
                />
              </div>
            ))}
          </fieldset>
        </>
      )}
      <div className="guide-actions">
        {editable &&
          (summary ? (
            <button
              type="button"
              disabled={busy || locked || needsReload}
              onClick={() => move(0)}
            >
              {c.edit}
            </button>
          ) : (
            step > 0 && (
              <button
                type="button"
                disabled={busy || locked || needsReload}
                onClick={() => move(step - 1)}
              >
                {c.back}
              </button>
            )
          ))}
        {!summary && (
          <button
            type="button"
            disabled={busy || locked || needsReload || !answers[key].length}
            onClick={() => move(step + 1)}
          >
            {step === steps.length - 1 ? c.summary : c.next} →
          </button>
        )}
        {needsReload ? (
          <button type="button" onClick={() => window.location.reload()}>
            {recovery.reload}
          </button>
        ) : (
          summary &&
          editable &&
          !saved && (
            <button type="button" disabled={busy} onClick={save}>
              {busy ? c.saving : locked ? recovery.retry : c.save}
            </button>
          )
        )}
        {summary && <Link href="/">{c.home}</Link>}
      </div>
      {saved && summary && (
        <p role="status">
          ✓ {c.saved} {tenantName}
        </p>
      )}
      {saved && summary && editable && routes && (
        <div className="store-start-links">
          {answers.agreement.includes('yes') && (
            <Link className="text-link" href="/intake/agreements">
              {routes.agreement}
            </Link>
          )}
          {(answers.intake.includes('single') ||
            answers.intake.includes('bags') ||
            answers.intake.includes('pickup')) &&
            (answers.intake.includes('bags') ||
            routes.full ||
            answers.intake.includes('pickup') ? (
              <Link className="text-link" href="/intake#bag-receiving">
                {routes.later}
              </Link>
            ) : (
              <Link className="text-link" href="/intake/quick">
                {routes.direct}
              </Link>
            ))}
          {(answers.intake.includes('owned') ||
            answers.intake.includes('new')) && (
            <Link className="text-link" href="/intake/purchases#purchases-new">
              {routes.purchases}
            </Link>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
