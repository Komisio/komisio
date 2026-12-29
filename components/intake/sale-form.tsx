'use client'
import { useBusyState } from '@/components/platform/work-activity'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from '@/components/platform/use-working-router'
import {
  NavigationLink as Link,
  useUnsavedChanges,
} from '@/components/platform/navigation-warning'
import { ReloadAction } from './reload-action'
import type { Dictionary } from '@/lib/i18n'
import { normalizePrice } from '@/lib/engine/manual-reception'
import { saleLineInput } from '@/lib/engine/sales'
import {
  discountedPriceOre,
  type DiscountUnit,
} from '@/lib/intake/sale-discount'
import { saleSearchRows, type SaleSearchItem } from '@/lib/engine/sale-search'
import { useIntakeAction } from './use-intake-action'
import { Button } from '@/components/ui/button'
import { ScanFocusButton, useScanFocus } from '@/components/platform/scan-focus'

const decimal = (ore: bigint) =>
  `${ore / 100n}.${String(ore % 100n).padStart(2, '0')}`
const positiveSalePrice = saleLineInput.shape.price.refine((p) => p !== '0.00')
const finalPrice = (input: string) =>
  positiveSalePrice.parse(normalizePrice(input))
type CartItem = SaleSearchItem & {
  price: string
  discount: string
  unit: DiscountUnit
}
const cartItem = (item: SaleSearchItem): CartItem => ({
  ...item,
  price: decimal(BigInt(item.priceOre)),
  discount: '',
  unit: 'percent',
})
export function SaleForm({
  tenantId,
  currency,
  d,
  intake,
  leaveUnsaved,
  canConfigureVat = false,
  initialItem,
  missingVat,
  unavailableItem = false,
  scanFocusLabel,
}: {
  missingVat: Record<
    NonNullable<SaleSearchItem['vatScope']>,
    string | null
  > | null
  initialItem?: SaleSearchItem
  unavailableItem?: boolean
  tenantId: string
  currency: string
  d: Dictionary['sales']
  intake: Dictionary['intake']
  leaveUnsaved: string
  canConfigureVat?: boolean
  scanFocusLabel: string
}) {
  const action = useIntakeAction(intake),
    router = useRouter()
  const [payment, setPayment] = useState('unspecified')
  const [note, setNote] = useState('')
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [externalId, setExternalId] = useState(() => crypto.randomUUID())
  const [query, setQuery] = useState(''),
    [results, setResults] = useState<SaleSearchItem[]>([])
  const [searched, setSearched] = useState(false),
    [searching, setSearching] = useBusyState(false)
  const [cart, setCart] = useState<CartItem[]>(() =>
    initialItem ? [cartItem(initialItem)] : [],
  )
  const [invalidPriceId, setInvalidPriceId] = useState<string | null>(null)
  const [error, setError] = useState(''),
    [saved, setSaved] = useState<string | null>(null)
  const searchVersion = useRef(0),
    searchInput = useRef<HTMLInputElement>(null)
  const locked = action.busy || action.locked || action.needsReload
  const confirmation = useRef<HTMLInputElement>(null)
  const reviewing = useRef(false)
  const missing = [
    ...new Set(
      cart.flatMap(({ vatScope }) =>
        vatScope && missingVat?.[vatScope] ? [missingVat[vatScope]] : [],
      ),
    ),
  ]
  useEffect(() => {
    function returned() {
      if (!reviewing.current || document.hidden) return
      reviewing.current = false
      router.refresh()
    }
    window.addEventListener('focus', returned)
    document.addEventListener('visibilitychange', returned)
    return () => {
      window.removeEventListener('focus', returned)
      document.removeEventListener('visibilitychange', returned)
    }
  }, [router])
  const scan = useScanFocus(searchInput, !locked)
  useUnsavedChanges(
    cart.length > 0 || note.trim() || payment !== 'unspecified' || action.locked
      ? leaveUnsaved
      : null,
  )
  let total: bigint | null = 0n
  try {
    for (const item of cart)
      total += BigInt(finalPrice(item.price).replace('.', ''))
  } catch {
    total = null
  }
  async function search() {
    const q = query.trim(),
      version = ++searchVersion.current
    if (q.length < 2 || locked) return
    const restoreFocus = scan.prepareRestore(true)
    setSearching(true)
    setError('')
    setResults([])
    setSearched(false)
    try {
      const r = await fetch(
        `/api/sales/items?${new URLSearchParams({ tenant: tenantId, q })}`,
        { cache: 'no-store' },
      )
      if (!r.ok) throw new Error()
      const rows = saleSearchRows.parse((await r.json()).items)
      if (version === searchVersion.current) {
        setResults(rows)
        setSearched(true)
        restoreFocus()
      }
    } catch {
      if (version === searchVersion.current) setError(d.searchFailed)
    } finally {
      if (version === searchVersion.current) setSearching(false)
    }
  }
  function add(item: SaleSearchItem) {
    setCart((current) =>
      current.some((i) => i.id === item.id) || current.length >= 50
        ? current
        : [...current, cartItem(item)],
    )
    setSaved(null)
    if (/^I-?[0-9A-F]{8}$/i.test(query.trim())) {
      ++searchVersion.current
      setQuery('')
      setResults([])
      setSearched(false)
      setSearching(false)
    }
    scan.focus(true)
  }
  function editLine(
    id: string,
    changes: Partial<Pick<CartItem, 'discount' | 'unit' | 'price'>>,
  ) {
    if (invalidPriceId === id) setInvalidPriceId(null)
    setCart((items) =>
      items.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    )
  }
  function editDiscount(item: CartItem, discount: string, unit: DiscountUnit) {
    const ore = discountedPriceOre(BigInt(item.priceOre), discount, unit)
    editLine(item.id, {
      discount,
      unit,
      price: ore === null ? '' : decimal(ore),
    })
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    if (!cart.length) return
    const restoreFocus = scan.prepareRestore()
    setError('')
    const lines: { itemId: string; price: string }[] = []
    for (const item of cart) {
      try {
        lines.push({
          itemId: item.id,
          price: finalPrice(item.price),
        })
      } catch {
        setInvalidPriceId(item.id)
        document
          .getElementById(`${item.discount ? 'discount' : 'price'}-${item.id}`)
          ?.focus()
        return
      }
    }
    setInvalidPriceId(null)
    const id = await action.run({
      action: 'recordSale',
      tenantId,
      requestId,
      provider: 'manual',
      note,
      paymentMethod: payment,
      externalId,
      occurredAt: new Date().toISOString(),
      currency,
      lines,
    })
    if (id) {
      setSaved(id)
      setCart([])
      setNote('')
      setPayment('unspecified')
      setResults([])
      setSearched(false)
      setQuery('')
      setRequestId(crypto.randomUUID())
      setExternalId(crypto.randomUUID())
      form.reset()
      router.refresh()
      restoreFocus()
    }
  }
  return (
    <section className="card intake-form sale-workspace">
      <p>{d.recordHint}</p>
      {unavailableItem && <p role="status">{d.itemUnavailable}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
        className="sale-search"
      >
        <label htmlFor="sale-search">{d.search}</label>
        <div className="row">
          <input
            ref={searchInput}
            id="sale-search"
            aria-describedby={scan.contextId}
            value={query}
            maxLength={120}
            disabled={locked}
            placeholder={d.searchHint}
            onChange={(e) => {
              ++searchVersion.current
              setQuery(e.target.value)
              setSearching(false)
              setResults([])
              setSearched(false)
            }}
          />
          <Button disabled={locked || searching || query.trim().length < 2}>
            {searching ? intake.busy : d.searchButton}
          </Button>
        </div>
        <ScanFocusButton
          scan={scan}
          label={scanFocusLabel}
          context={d.title}
          disabled={locked}
        />
      </form>
      {searched && !results.length && <p role="status">{d.noMatches}</p>}
      {results.length > 20 && <p>{d.narrowSearch}</p>}
      <ul className="sale-search-results">
        {results.slice(0, 20).map((item) => (
          <li key={item.id}>
            <span>
              <strong>{item.title}</strong>
              <small>
                I-{item.id.slice(0, 8).toUpperCase()} ·{' '}
                {decimal(BigInt(item.priceOre))} {currency}
              </small>
            </span>
            <Button
              type="button"
              variant="secondary"
              disabled={
                locked ||
                cart.some((i) => i.id === item.id) ||
                cart.length >= 50
              }
              onClick={() => add(item)}
            >
              {cart.some((i) => i.id === item.id) ? d.added : d.add}
            </Button>
          </li>
        ))}
      </ul>
      <h3>
        {d.cart} <small>({cart.length}/50)</small>
      </h3>
      {!cart.length && <p>{d.cartEmpty}</p>}
      <form onSubmit={submit}>
        <fieldset disabled={locked} className="intake-fields">
          {cart.length > 0 &&
            !locked &&
            (missing.length > 0 || action.saleVatRequired) && (
              <div className="intake-notice sale-readiness">
                {missing.length > 0 && (
                  <p>
                    <strong>{d.vatBeforeSale}</strong> {missing.join(' · ')}
                  </p>
                )}
                {canConfigureVat ? (
                  <>
                    <a
                      className="text-link"
                      href="/settings#policy-section-vat"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        reviewing.current = true
                        if (confirmation.current)
                          confirmation.current.checked = false
                      }}
                    >
                      {d.configureVat}
                    </a>
                    <small>{d.reviewCart}</small>
                  </>
                ) : (
                  <p>{d.askManager}</p>
                )}
              </div>
            )}
          <ul className="sale-cart">
            {cart.map((item) => (
              <li key={item.id}>
                <span>
                  <strong>{item.title}</strong>
                  <small>I-{item.id.slice(0, 8).toUpperCase()}</small>
                  <small>
                    {d.cataloguePrice} {decimal(BigInt(item.priceOre))}{' '}
                    {currency}
                  </small>
                </span>
                <div>
                  <label htmlFor={`discount-${item.id}`}>{d.discount}</label>
                  <div className="sale-discount">
                    <input
                      id={`discount-${item.id}`}
                      inputMode="decimal"
                      value={item.discount}
                      aria-invalid={
                        (!!item.discount && !item.price) || undefined
                      }
                      aria-describedby={
                        item.discount && !item.price
                          ? `discount-error-${item.id}`
                          : undefined
                      }
                      onChange={(e) =>
                        editDiscount(item, e.target.value, item.unit)
                      }
                    />
                    <select
                      aria-label={d.discountUnit}
                      value={item.unit}
                      onChange={(e) => {
                        const unit =
                          e.target.value === 'amount' ? 'amount' : 'percent'
                        if (item.discount)
                          editDiscount(item, item.discount, unit)
                        else editLine(item.id, { unit })
                      }}
                    >
                      <option value="percent">%</option>
                      <option value="amount">{currency}</option>
                    </select>
                  </div>
                  {item.discount && !item.price && (
                    <small id={`discount-error-${item.id}`} role="alert">
                      {d.discountInvalid}
                    </small>
                  )}
                </div>
                <div>
                  <label htmlFor={`price-${item.id}`}>
                    {d.price} ({currency})
                  </label>
                  <input
                    id={`price-${item.id}`}
                    inputMode="decimal"
                    required={!item.discount}
                    value={item.price}
                    aria-invalid={
                      (!item.discount && invalidPriceId === item.id) ||
                      undefined
                    }
                    aria-describedby={
                      !item.discount && invalidPriceId === item.id
                        ? `price-error-${item.id}`
                        : undefined
                    }
                    onChange={(e) =>
                      editLine(item.id, { price: e.target.value, discount: '' })
                    }
                  />
                  {!item.discount && invalidPriceId === item.id && (
                    <small id={`price-error-${item.id}`} role="alert">
                      {d.priceInvalid}
                    </small>
                  )}
                </div>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    if (invalidPriceId === item.id) setInvalidPriceId(null)
                    setCart(cart.filter((i) => i.id !== item.id))
                  }}
                >
                  {d.remove}
                </button>
              </li>
            ))}
          </ul>
          {cart.length > 0 && (
            <>
              <p className="sale-total">
                {d.total}:{' '}
                <strong>
                  {total === null ? '—' : decimal(total)} {currency}
                </strong>
              </p>
              <label htmlFor="sale-payment">{d.paymentMethod}</label>
              <select
                id="sale-payment"
                value={payment}
                onChange={(event) => setPayment(event.target.value)}
                aria-describedby="sale-payment-hint"
              >
                {Object.entries(d.paymentMethods).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <small id="sale-payment-hint">{d.paymentHint}</small>
              <label htmlFor="sale-note">{d.note}</label>
              <textarea
                id="sale-note"
                value={note}
                maxLength={500}
                aria-describedby="sale-note-hint"
                onChange={(event) => setNote(event.target.value)}
              />
              <small id="sale-note-hint">{d.noteHint}</small>
              <label className="intake-confirm">
                <input ref={confirmation} type="checkbox" required />
                {d.confirm}
              </label>
            </>
          )}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {action.error && <p role="alert">{action.error}</p>}

        {action.needsReload && <ReloadAction label={intake.reload} />}
        {cart.length > 0 && (
          <Button type="submit" disabled={action.busy || action.needsReload}>
            {action.busy
              ? intake.busy
              : action.locked
                ? intake.retry
                : d.record}
          </Button>
        )}
        {saved && (
          <p role="status">
            {d.recorded}{' '}
            <Link className="text-link" href={`/intake/sales/${saved}`}>
              {d.open}
            </Link>
          </p>
        )}
      </form>
    </section>
  )
}
