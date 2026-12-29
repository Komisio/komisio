'use client'
import { SimilarItems } from './similar-items'
import { PriceInput } from './price-input'
import { ScanFocusButton, useScanFocus } from '@/components/platform/scan-focus'
import {
  categoryChoices,
  type ItemCategory,
} from '@/lib/engine/item-categories'
import { CreateItemType } from './create-item-type'
import { useWorkActivity } from '@/components/platform/work-activity'
import { ReceivingPanel } from './receiving-panel'
import { QuickSellerAgreement } from './quick-seller-agreement'
import type { AgreementSummary } from './seller-agreement-fields'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import {
  NavigationLink as Link,
  useNavigationWarning,
  useConfirmNavigation,
} from '@/components/platform/navigation-warning'
import { useRouter } from '@/components/platform/use-working-router'
import { QuickSellerPicker } from './quick-seller-picker'
import { Camera, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { intlLocale, type Dictionary } from '@/lib/i18n'
import { quickAiProposal } from '@/lib/intake/quick-ai-proposal'
import { quickPriceOre } from '@/lib/intake/quick-price'
import { itemFromListHref } from '@/lib/intake/item-return'
import {
  quickReceiveResult,
  type QuickReceiveResult,
} from '@/lib/intake/quick-receive-result'
import {
  createdReception,
  photoReferences,
  savedSources,
  uploadedPhoto,
  type PhotoSource,
} from '@/lib/intake/quick-photo-results'
import { labelOf, type AttributeVocabulary } from '@/lib/engine/attributes'
import {
  intakeVisibility,
  visibleIntakeQuestions,
  visibleIntakeFacts,
} from '@/lib/intake/intake-field-visibility'

type Seller = { id: string; name: string; contact: string | null }
type Printer = { id: string; name: string }
type PrintAttempt = {
  tenantId: string
  requestId: string
  printerId: string
  kind: 'item'
  referenceKind: 'item'
  referenceId: string
  copies: 1
}
/** Slug to value. Which slugs appear is decided by the item type, so a lamp
 * shows a socket where a sweater shows a size. */
type Facts = Record<string, string>
const emptyFacts: Facts = { description: '' }
const PRINTER_KEY = 'komisio-quick-printer'
/** A reply the server actually gave: its code and HTTP status. */
class RequestFailure extends Error {
  constructor(
    code: string,
    readonly status: number,
  ) {
    super(code)
  }
}
/**
 * Refusals the quick route answers with 4xx before anything is accepted for
 * this request: the engine raised inside its transaction, so the item does
 * not exist and the staff member may correct and resend. Everything else
 * (5xx, REQUEST_FAILED, unknown codes, non-JSON, network) is uncertain: the
 * item may have been accepted and only the reply was lost.
 */
const DEFINITIVE = new Set([
  'INVALID_INPUT',
  'DESCRIPTION_REQUIRED',
  'GROUP_NOT_FOUND',
  'CATEGORY_NOT_FOUND',
  'ITEM_TYPE_UNDEFINED',
  'INTAKE_PROFILE_FULL',
  'RECEPTION_NOT_FOUND',
  'RECEPTION_CHANGED',
  'BAG_COMPLETED',
  'RECEPTION_SESSION_SELLER',
  'AGREEMENT_REQUIRED',
  'SELLER_APPROVAL_REQUIRED',
  'CURRENCY_MISMATCH',
  'PLAN_LIMIT_ITEMS',
  'PLAN_PLUS_REQUIRED',
  'FORBIDDEN',
  'AUTH_REQUIRED',
  'TENANT_CHANGED',
  'NOT_FOUND',
])
const definitive = (e: unknown) =>
  e instanceof RequestFailure &&
  e.status >= 400 &&
  e.status < 500 &&
  DEFINITIVE.has(e.message)
/**
 * Definitive refusals that say the page's picture is stale (another window,
 * another store, a changed policy or currency). Sending the same fields again
 * repeats the refusal, so the way forward is a reload; the fields stay
 * editable because nothing was accepted.
 */
const STALE = new Set([
  'RECEPTION_CHANGED',
  'CATEGORY_NOT_FOUND',
  'BAG_COMPLETED',
  'RECEPTION_NOT_FOUND',
  'RECEPTION_SESSION_SELLER',
  'TENANT_CHANGED',
  'CURRENCY_MISMATCH',
  'INTAKE_PROFILE_FULL',
])
/**
 * Photo phases. An invalid file is refused by the upload route before any
 * object is written, so the file itself may be replaced. Stale or context
 * refusals leave the visible photo unresolved: the same bytes may be retried
 * or the page reloaded. PHOTO_UPLOAD_FAILED is deliberately absent: it can
 * follow a partially stored object, so it stays uncertain.
 */
const PHOTO_INVALID = new Set([
  'INVALID_IMAGE',
  'IMAGE_TOO_LARGE',
  'INVALID_INPUT',
])
const PHOTO_STALE = new Set([
  'INVALID_INPUT',
  'SELLER_NOT_FOUND',
  'RECEPTION_NOT_FOUND',
  'RECEPTION_CHANGED',
  'BAG_COMPLETED',
  'RECEPTION_SOURCE_CHANGED',
  'FORBIDDEN',
  'AUTH_REQUIRED',
  'TENANT_CHANGED',
  'NOT_FOUND',
])
/** The reception the engine will hold for this garment attempt, with the
 * store, seller and bag it was started for frozen in: a retry after an await
 * must not read those anew. */
type Reception = {
  createId: string
  tenantId: string
  sellerId: string
  bagId?: string
  sessionId?: string
}
/** One chosen file with the identities its phases reuse until confirmed. */
type PhotoAttempt = {
  file: File
  previewUrl: string
  photoId: string
  saveId: string
  source?: PhotoSource
  saved?: boolean
  assisted?: boolean
}

/**
 * One screen: seller, photo, facts (filled by the assistant when the store
 * has one), price, printer. Saving makes the item and queues the label.
 * The seller and printer stay selected for the next garment.
 */
export function QuickReception({
  tenantId,
  sellers,
  sellersTotal = sellers.length,
  printers,
  assistance,
  similar = false,
  vocabulary: initialVocabulary,
  typeSettings,
  initialSeller,
  emptyDirectory = false,
  termsSummary,
  canManageTypes = false,
  groups = [],
  categories = [],
  lang,
  currency,
  scanFocusLabel,
  d,
  bagId,
  sellerForms,
  agreement,
}: {
  tenantId: string
  sellers: Seller[]
  sellersTotal?: number
  printers: Printer[]
  assistance: boolean
  similar?: boolean
  vocabulary: AttributeVocabulary
  typeSettings: Dictionary['vocabularySettings']
  initialSeller?: Seller
  emptyDirectory?: boolean
  termsSummary?: React.ReactNode
  canManageTypes?: boolean
  groups?: { id: string; name: string }[]
  categories?: ItemCategory[]
  lang: string
  currency: string
  scanFocusLabel: string
  d: Dictionary['quickIntake']
  bagId?: string
  sellerForms?: {
    intake: Dictionary['intake']
    details: Dictionary['sellerDetails']
    agreements: Dictionary['agreements']
  }
  agreement?: AgreementSummary | null
}) {
  const [itemSequence, advance] = useState(0)
  const [vocabulary, setVocabulary] = useState(initialVocabulary)
  const [creatingType, setCreatingType] = useState(false)
  const wasCreatingType = useRef(false)
  useEffect(() => {
    if (wasCreatingType.current && !creatingType)
      document.getElementById('quick-item-type')?.focus()
    wasCreatingType.current = creatingType
  }, [creatingType])
  function closeType() {
    setCreatingType(false)
  }
  const router = useRouter()
  const confirmNavigation = useConfirmNavigation()
  const [registering, setRegistering] = useState(
    !!sellerForms && emptyDirectory && !initialSeller && !bagId,
  )
  const [more, setMore] = useState(false)
  const [registrationLocked, setRegistrationLocked] = useState(false)
  const [agreementRevision, setAgreementRevision] = useState(0)
  const [registered, setRegistered] = useState(false)
  const [agreementGuard, setAgreementGuard] = useState({
    dirty: false,
    locked: false,
  })
  function reloadAgreement() {
    if (agreementGuard.locked) return
    if (agreementGuard.dirty && !window.confirm(d.workspace.leaveSeller)) return
    setAgreementGuard({ dirty: false, locked: false })
    setAgreementRevision((revision) => revision + 1)
    requestAnimationFrame(() =>
      document.getElementById('quick-seller-evidence')?.focus(),
    )
  }
  const [seller, setSeller] = useState<Seller | null>(
      bagId ? (sellers[0] ?? null) : (initialSeller ?? null),
    ),
    [printerId, setPrinterId] = useState(''),
    [facts, setFacts] = useState<Facts>(emptyFacts),
    [itemType, setItemType] = useState<string | null>(null),
    [assortment, setAssortment] = useState(''),
    [categoryId, setCategoryId] = useState(''),
    [categoryTouched, setCategoryTouched] = useState(false),
    [manualPrice, setManualPrice] = useState<string | null>(null),
    [previousPrice, rememberPrice] = useState<string | null>(null),
    [suggestedPrice, setSuggestedPrice] = useState(''),
    [photoUrl, setPhotoUrl] = useState<string | null>(null),
    [session, setSession] = useState<{ id: string; revision: number } | null>(
      null,
    ),
    [stage, setStage] = useState<
      'idle' | 'uploading' | 'assisting' | 'saving' | 'printing'
    >('idle'),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [validationRequested, setValidationRequested] = useState(false),
    [done, setDone] = useState<{
      reference: string
      itemId: string
      sessionId: string
      printJobId: string | null
      price: QuickReceiveResult['price']
    } | null>(null)
  // A deliberately cleared price is a manual edit too. A late response
  // can only update the suggestion, never a staff entry.
  const price = manualPrice ?? suggestedPrice
  // The description leads the form; other questions follow profile order. Changing the type
  // changes the questions; answers to questions the new type does not ask are
  // dropped rather than sent for an item they do not describe.
  const visible = intakeVisibility(vocabulary, itemType)
  const effectiveType = visible('itemType') ? itemType : null
  const questions = visibleIntakeQuestions(vocabulary, effectiveType)
  const hasDetails =
    visible('assortment') ||
    visible('itemType') ||
    visible('category') ||
    questions.some((q) => q.definition.slug !== 'description')
  const expectedDetails = questions.some(
    (q) => q.definition.slug !== 'description' && q.expected,
  )
  const expanded = more || creatingType || expectedDetails
  const descriptionRequired =
    vocabulary.registration?.settings.descriptionRequired ?? false
  const [internalNote, setInternalNote] = useState('')
  const [lastSaved, setLastSaved] = useState<{
    reference: string
    itemId: string
    sessionId: string
    price: NonNullable<QuickReceiveResult['price']>
    sellerName: string
    description: string
    labelQueued: boolean
  } | null>(null)
  const activeTypes = vocabulary.types.filter((t) => t.active)
  const categoryOptions = categoryChoices(
    categories.filter((c) => c.active),
    lang,
  )
  const similarFacts = similar ? visibleIntakeFacts(facts, questions) : {}
  const similarText = similar
    ? [
        similarFacts.brand,
        visible('category')
          ? categoryOptions.find((c) => c.id === categoryId)?.name
          : null,
        activeTypes.find((t) => t.slug === effectiveType)?.slug,
        similarFacts.description,
        similarFacts.size,
        similarFacts.color,
        similarFacts.material,
        similarFacts.condition,
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 512)
    : ''
  function selectType(slug: string | null) {
    setItemType(slug)
    setCategoryTouched(false)
    const suggested = vocabulary.types.find(
      (t) => t.slug === slug,
    )?.suggested_category_id
    setCategoryId(
      categoryOptions.some((c) => c.id === suggested) ? suggested! : '',
    )
  }
  const running = useRef(false)
  const itemTypeEnter = useRef(false)
  // One request id per garment attempt. It names the reception the engine
  // derives, so a corrected resend after a validation refusal reuses the same
  // (possibly already created) session instead of leaving an empty one behind.
  const requestId = useRef<string | null>(null)
  // The exact command whose reply was lost, with the printer chosen for it.
  // While it exists the next click resends it verbatim and the engine replays
  // the same item; nothing on screen may suggest that edits would apply.
  const attempt = useRef<{
    command: Record<string, unknown>
    printerId: string
    continueAfterSave: boolean
  } | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const [stale, setStale] = useState(false)
  const pendingPrint = useRef<PrintAttempt | null>(null)
  const printing = useRef(false)
  const [printIssue, setPrintIssue] = useState<'uncertain' | 'refused' | null>(
    null,
  )
  // Photo phases keep their identities here so a retry repeats exactly the
  // phases that were not confirmed; nothing is re-derived from the fields.
  const reception = useRef<Reception | null>(null)
  const photo = useRef<PhotoAttempt | null>(null)
  const photoWasUncertain = useRef(false)
  const [photoIssue, setPhotoIssue] = useState<
    'invalid' | 'stale' | 'uncertain' | null
  >(null)
  const [photoError, setPhotoError] = useState('')
  const photoUnresolved = photoIssue === 'stale' || photoIssue === 'uncertain'
  // A selected seller/type or remembered printer alone is not unsaved item
  // content. Type selection carries over to the next item on purpose.
  const hasUnsavedItem =
    !done &&
    (internalNote.length > 0 ||
      Object.values(facts).some((value) => value.length > 0) ||
      assortment.length > 0 ||
      categoryTouched ||
      price.length > 0 ||
      photoUrl !== null ||
      uncertain ||
      photoUnresolved)
  useNavigationWarning(hasUnsavedItem ? d.leaveItem : null)
  useEffect(() => {
    if (!hasUnsavedItem) return
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [hasUnsavedItem])
  // Fields and photos must wait for React to attach their handlers. Otherwise
  // an early native edit can be lost when the next controlled field changes.
  // The first client frame still matches the server.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 0)
    return () => {
      clearTimeout(timer)
      // Leaving the screen with a preview still shown: release its object URL
      // (a StrictMode cleanup before any photo exists has nothing to do).
      if (photo.current) URL.revokeObjectURL(photo.current.previewUrl)
    }
  }, [])
  const descriptionInput = useRef<HTMLTextAreaElement>(null)
  const priceInput = useRef<HTMLInputElement>(null)
  const itemScan = useScanFocus(
    visible('description') ? descriptionInput : priceInput,
    ready && stage === 'idle' && !!seller && !done && !uncertain,
  )
  const { focusNext: focusNextField } = itemScan
  const fileInput = useRef<HTMLInputElement>(null)
  const itemHeading = useRef<HTMLHeadingElement>(null)
  const doneHeading = useRef<HTMLHeadingElement>(null)
  const focusNextItem = useRef(false)
  useEffect(() => {
    // Only an explicit seller selection or Next item moves the user's place.
    // A touch session that already used the field can continue typing/scanning.
    if (
      !focusNextItem.current ||
      !seller ||
      done ||
      !ready ||
      stage !== 'idle' ||
      !itemHeading.current
    )
      return
    focusNextItem.current = false
    if (!focusNextField()) itemHeading.current.focus({ preventScroll: true })
    itemHeading.current.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [seller, done, ready, stage, focusNextField])
  useEffect(() => {
    // A completed save unmounts the button that had focus. Move focus to
    // the confirmation heading so completion is announced and the next Tab
    // reaches "Next item" instead of starting over from the page top.
    if (!done || !doneHeading.current) return
    doneHeading.current.focus({ preventScroll: true })
    doneHeading.current.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [done])
  const errors = d.errors as Record<string, string>
  useEffect(() => {
    // The remembered printer is a per-browser convenience; it is applied
    // after hydration so the server and client render the same first frame.
    let saved: string | null = null
    try {
      saved = localStorage.getItem(PRINTER_KEY)
    } catch {
      /* Storage unavailable: no remembered printer. */
    }
    if (!saved || !printers.some((p) => p.id === saved)) return
    const remembered = saved
    const timer = setTimeout(() => setPrinterId(remembered), 0)
    return () => clearTimeout(timer)
  }, [printers])
  const sellerId = seller?.id ?? null
  const post = async (path: string, body: object) => {
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok)
      throw new RequestFailure(
        typeof data.error === 'string' ? data.error : 'REQUEST_FAILED',
        r.status,
      )
    return data
  }
  const fail = (e: unknown) => {
    const code = e instanceof Error ? e.message : ''
    setError(errors[code] ?? d.failed)
  }

  async function runPrint() {
    const command = pendingPrint.current
    if (!command || printing.current || printIssue === 'refused') return false
    printing.current = true
    setStage('printing')
    setPrintIssue(null)
    setMessage('')
    try {
      const result = await post('/api/print', command)
      if (result?.ok !== true || result?.id !== command.requestId)
        throw new Error('UNCONFIRMED_PRINT')
      pendingPrint.current = null
      setMessage(d.printed)
      doneHeading.current?.focus({ preventScroll: true })
      return true
    } catch (error) {
      setPrintIssue(
        error instanceof RequestFailure &&
          error.status >= 400 &&
          error.status < 500
          ? 'refused'
          : 'uncertain',
      )
      setMessage(d.printFailed)
      return false
    } finally {
      printing.current = false
      setStage('idle')
    }
  }

  function dropPhoto() {
    if (photo.current) URL.revokeObjectURL(photo.current.previewUrl)
    photo.current = null
    setPhotoUrl(null)
    if (fileInput.current) fileInput.current.value = ''
  }

  /** A newly chosen file: fresh photo identities on this attempt's reception. */
  async function onPhoto(file: File) {
    // An unresolved photo is never replaced by choosing another file; the
    // input is disabled then, and this guard covers a queued change event.
    if (running.current || !sellerId || session || photoUnresolved) return
    if (photo.current) URL.revokeObjectURL(photo.current.previewUrl)
    photo.current = {
      file,
      previewUrl: URL.createObjectURL(file),
      photoId: crypto.randomUUID(),
      saveId: crypto.randomUUID(),
    }
    reception.current ??= {
      createId: crypto.randomUUID(),
      tenantId,
      sellerId,
      ...(bagId ? { bagId } : {}),
    }
    setPhotoUrl(photo.current.previewUrl)
    await runPhoto()
  }

  /**
   * Create the reception, upload the photo, save it as a source, then ask the
   * assistant once. Each phase is skipped when already confirmed and repeated
   * with the same identity otherwise, so a lost reply is retried exactly: the
   * engine replays the create and the save by id, storage accepts the same
   * bytes for the same object.
   */
  async function runPhoto() {
    const p = photo.current,
      r = reception.current
    if (running.current || !sellerId || !p || !r) return
    running.current = true
    setPhotoError('')
    setPhotoIssue(null)
    setStage('uploading')
    let phase: 'create' | 'upload' | 'save' = 'create'
    try {
      if (!r.sessionId) {
        const created = createdReception.parse(
          await post('/api/intake', {
            action: 'createReception',
            ...(r.bagId ? { bagId: r.bagId } : {}),
            tenantId: r.tenantId,
            requestId: r.createId,
            sellerId: r.sellerId,
          }),
        )
        // The engine names the reception by the request id it was given.
        if (created.id !== r.createId) throw new Error('CREATE_MISMATCH')
        r.sessionId = created.id
        // A phase confirmed with its exact identity settles whatever was
        // uncertain about it; the next phase starts with a clean slate.
        photoWasUncertain.current = false
      }
      phase = 'upload'
      if (!p.source) {
        const uploaded = await fetch(
          `/api/reception/${r.sessionId}/photo?photo=${p.photoId}&tenant=${r.tenantId}`,
          { method: 'POST', body: p.file },
        )
        const body = await uploaded.json().catch(() => ({}))
        if (!uploaded.ok)
          throw new RequestFailure(
            typeof body.error === 'string' ? body.error : 'PHOTO_UPLOAD_FAILED',
            uploaded.status,
          )
        const upload = uploadedPhoto.parse(body)
        // Only this photo of this reception may travel into the source save.
        if (
          upload.source.id !== p.photoId ||
          !photoReferences(r.tenantId, r.sessionId, p.photoId).includes(
            upload.source.reference,
          )
        )
          throw new Error('PHOTO_MISMATCH')
        p.source = upload.source
        photoWasUncertain.current = false
      }
      phase = 'save'
      if (!p.saved) {
        const saved = savedSources.parse(
          await post('/api/intake', {
            action: 'saveReceptionSources',
            tenantId: r.tenantId,
            requestId: p.saveId,
            sessionId: r.sessionId,
            expectedRevision: 0,
            sources: [p.source],
          }),
        )
        if (saved.id !== p.saveId) throw new Error('SAVE_MISMATCH')
        p.saved = true
        photoWasUncertain.current = false
      }
      const current = { id: r.sessionId, revision: 1 }
      setSession(current)
      // The assistant is asked once per saved photo, never again on a rerun.
      if (assistance && !p.assisted) {
        p.assisted = true
        setStage('assisting')
        setMessage(d.aiWorking)
        try {
          const result = await post('/api/reception/assistance', {
            tenantId,
            sessionId: current.id,
            requestId: crypto.randomUUID(),
            revision: current.revision,
          })
          const s = result?.proposal?.suggestions
          if (result?.status === 'proposed' && s) {
            const filled = quickAiProposal(s)
            setFacts(filled.facts)
            if (
              filled.itemType ||
              Object.keys(filled.facts).some(
                (k) => k !== 'description' && filled.facts[k],
              )
            )
              setMore(true)
            selectType(filled.itemType)
            setSuggestedPrice(filled.price)
            setMessage(d.aiDone)
          } else setMessage(d.aiUnavailable)
        } catch {
          setMessage(d.aiFailed)
        }
      } else setMessage('')
    } catch (e) {
      const code = e instanceof RequestFailure ? e.message : ''
      const refused =
        e instanceof RequestFailure && e.status >= 400 && e.status < 500
      const known =
        refused && (PHOTO_INVALID.has(code) || PHOTO_STALE.has(code))
      if (known && photoWasUncertain.current) {
        // A refusal now is no proof about the earlier unanswered phase; the
        // same identities stay and the refusal is shown as detail only.
        setPhotoIssue('uncertain')
        setPhotoError(`${d.photoUncertain} ${errors[code] ?? ''}`.trim())
      } else if (phase === 'upload' && refused && PHOTO_INVALID.has(code)) {
        // A first, answered refusal of the bytes: nothing was written for
        // this photo id, so the file is replaced on the same reception.
        dropPhoto()
        setPhotoIssue('invalid')
        setPhotoError(errors[code] ?? errors.REQUEST_FAILED)
      } else if (known) {
        setPhotoIssue('stale')
        setPhotoError(errors[code] ?? errors.REQUEST_FAILED)
      } else {
        photoWasUncertain.current = true
        setPhotoIssue('uncertain')
        setPhotoError(d.photoUncertain)
      }
    } finally {
      running.current = false
      setStage('idle')
    }
  }

  function buildCommand() {
    const ore = quickPriceOre(price)
    if (
      (descriptionRequired && !(facts.description ?? '').trim()) ||
      ore === null
    )
      return null
    const cleaned = visibleIntakeFacts(facts, questions)
    requestId.current ??= crypto.randomUUID()
    return {
      ...(bagId ? { bagId } : {}),
      tenantId,
      requestId: requestId.current,
      sellerId,
      // A reception created for a photo that was then replaced is reused
      // rather than left empty beside a derived one.
      sessionId: session?.id ?? reception.current?.sessionId ?? null,
      expectedRevision: session?.revision ?? 0,
      facts: cleaned,
      ...(visible('internalNote') ? { internalNote } : {}),
      ...(visible('itemType') ? { itemType: effectiveType } : {}),
      ...(visible('assortment') ? { assortment: assortment || null } : {}),
      ...(visible('category') ? { categoryId: categoryId || null } : {}),
      priceOre: ore,
    }
  }

  async function submit(continueAfterSave: boolean) {
    if (running.current || !sellerId || photoUnresolved) return
    // A lost reply is retried with the very command that was sent, never with
    // whatever the fields hold now.
    let current = attempt.current
    if (!current) {
      const command = buildCommand()
      if (!command) {
        setValidationRequested(true)
        setError(d.fillIn)
        requestAnimationFrame(() => {
          document
            .getElementById(
              descriptionRequired && !(facts.description ?? '').trim()
                ? 'quick-description'
                : 'quick-price',
            )
            ?.focus()
        })
        return
      }
      current = { command, printerId, continueAfterSave }
      attempt.current = current
    }
    running.current = true
    setLastSaved(null)
    setError('')
    setStage('saving')
    try {
      // A 200 is only a confirmation when it carries the item: a truncated or
      // malformed body leaves the outcome as unknown as a lost reply.
      const result = quickReceiveResult.parse(
        await post('/api/intake/quick', current.command),
      )
      attempt.current = null
      setUncertain(false)
      setStale(false)
      const printJobId = current.printerId ? crypto.randomUUID() : null
      setDone({
        reference: result.reference,
        itemId: result.itemId,
        sessionId: result.sessionId,
        printJobId,
        price: result.price,
      })
      let labelConfirmed = !printJobId
      if (printJobId) {
        pendingPrint.current = {
          tenantId,
          requestId: printJobId,
          printerId: current.printerId,
          kind: 'item',
          referenceKind: 'item',
          referenceId: result.itemId,
          copies: 1,
        }
        labelConfirmed = await runPrint()
      } else setMessage('')
      // Queue confirmation is not physical printing. Keep the full recovery
      // view whenever the accepted price or label queue outcome is unavailable.
      if (current.continueAfterSave && result.price && labelConfirmed) {
        setLastSaved({
          reference: result.reference,
          itemId: result.itemId,
          sessionId: result.sessionId,
          price: result.price,
          sellerName: seller?.name ?? '',
          description: facts.description ?? '',
          labelQueued: !!printJobId,
        })
        resetItem()
      }
      if (bagId) {
        // A saved item sorts first; keep the confirmation visible while refreshing that page.
        const url = new URL(window.location.href)
        if (url.searchParams.has('itemPage')) {
          url.searchParams.delete('itemPage')
          window.history.replaceState(
            null,
            '',
            url.pathname + url.search + url.hash,
          )
        }
        router.refresh()
      }
    } catch (e) {
      if (definitive(e) && !uncertain) {
        // Nothing was accepted for this request: the fields may be corrected
        // and sent again under the same request id. A stale picture also gets
        // the reload the message asks for.
        attempt.current = null
        setStale(STALE.has((e as RequestFailure).message))
        fail(e)
      } else if (definitive(e)) {
        // A refusal now does not prove the earlier, unanswered attempt did not
        // go through. Keep the attempt frozen with the uncertainty stated
        // first; the refusal is detail. Retry and reload stay available.
        const detail = errors[(e as RequestFailure).message]
        setError(detail ? `${d.uncertain} ${detail}` : d.uncertain)
      } else {
        setUncertain(true)
        setError(d.uncertain)
      }
    } finally {
      running.current = false
      setStage('idle')
    }
  }

  function next() {
    if (running.current || printing.current) return
    resetItem()
  }

  function resetItem() {
    advance((n) => n + 1)
    focusNextItem.current = true
    attempt.current = null
    requestId.current = null
    pendingPrint.current = null
    setPrintIssue(null)
    setUncertain(false)
    setStale(false)
    setDone(null)
    setFacts(emptyFacts)
    setInternalNote('')
    selectType(itemType)
    rememberPrice(null)
    setManualPrice(null)
    setSuggestedPrice('')
    dropPhoto()
    reception.current = null
    photoWasUncertain.current = false
    setPhotoIssue(null)
    setPhotoError('')
    setSession(null)
    setMessage('')
    setError('')
    setValidationRequested(false)
  }

  function guardTypeEnter(event: MouseEvent<HTMLButtonElement>) {
    // Suppress only the implicit click from Enter in the type list.
    if (itemTypeEnter.current && event.detail === 0) event.preventDefault()
    itemTypeEnter.current = false
  }

  useWorkActivity(stage !== 'idle')
  const busy = !ready || stage !== 'idle'
  const invalidDescription =
    validationRequested &&
    descriptionRequired &&
    !(facts.description ?? '').trim()
  const priceLocked =
    !ready || uncertain || stage === 'saving' || stage === 'printing' || !!done
  const invalidPrice = validationRequested && quickPriceOre(price) === null
  // One input per question the item type asks, shaped by the definition: a
  // number carries its unit, a choice offers its values by their stable ids,
  // and free text stays free text.
  const question = (definition: AttributeVocabulary['definitions'][number]) => {
    const key = definition.slug,
      id = `quick-${key}`,
      label = labelOf(definition, lang),
      set = (value: string) => setFacts({ ...facts, [key]: value })
    return (
      <div
        className={`field${key === 'description' ? ' quick-description' : ''}`}
        key={key}
      >
        <label htmlFor={id}>
          {label}
          {definition.unit ? ` (${definition.unit})` : ''}
        </label>
        {definition.data_type === 'choice' ? (
          <select
            id={id}
            value={facts[key] ?? ''}
            required={key === 'description' && descriptionRequired}
            disabled={busy || !!done || uncertain}
            onChange={(e) => set(e.target.value)}
          >
            <option value="">{d.chooseValue}</option>
            {definition.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {labelOf({ slug: choice.id, labels: choice.labels }, lang)}
              </option>
            ))}
          </select>
        ) : definition.data_type === 'boolean' ? (
          <input
            id={id}
            type="checkbox"
            checked={facts[key] === 'true'}
            disabled={busy || !!done || uncertain}
            onChange={(e) => set(e.target.checked ? 'true' : '')}
          />
        ) : key === 'description' ? (
          <textarea
            ref={descriptionInput}
            id={id}
            value={facts[key] ?? ''}
            rows={3}
            maxLength={1000}
            required={descriptionRequired}
            aria-invalid={invalidDescription || undefined}
            aria-describedby={[
              itemScan.contextId,
              invalidDescription ? 'quick-description-error' : null,
            ]
              .filter(Boolean)
              .join(' ')}
            disabled={busy || !!done || uncertain}
            onChange={(e) => set(e.target.value)}
          />
        ) : (
          <input
            id={id}
            value={facts[key] ?? ''}
            inputMode={definition.data_type === 'number' ? 'decimal' : 'text'}
            maxLength={1000}
            required={key === 'description'}
            disabled={busy || !!done || uncertain}
            onChange={(e) => set(e.target.value)}
          />
        )}
        {key === 'description' && (
          <ScanFocusButton
            scan={itemScan}
            label={scanFocusLabel}
            context={d.garment}
            disabled={busy || !!done || uncertain}
          />
        )}
        {key === 'description' && invalidDescription && (
          <small id="quick-description-error" className="error">
            {d.descriptionRequired}
          </small>
        )}
      </div>
    )
  }
  const savedSummary = lastSaved
    ? [
        d.savedNext,
        lastSaved.reference,
        lastSaved.sellerName,
        new Intl.NumberFormat(intlLocale(lang), {
          style: 'currency',
          currency: lastSaved.price.currency,
          currencyDisplay: 'code',
        }).format(Number(lastSaved.price.amount)),
        lastSaved.labelQueued ? d.printed : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  return (
    <div className={`quick-reception${bagId ? ' bag-quick-reception' : ''}`}>
      <span className="sr-only" role="status" aria-live="polite">
        {stage === 'uploading' ? d.busy : message || savedSummary}
      </span>
      {!bagId && (
        <>
          {seller && (
            <div
              className="quick-seller-context"
              id="quick-selected-seller"
              tabIndex={-1}
            >
              <div>
                <small>{d.seller}</small>
                <strong>{seller.name}</strong>
                {seller.contact && <span>{seller.contact}</span>}
              </div>
              <div className="quick-seller-actions">
                <Link
                  className="text-link"
                  href={`/intake/sellers/${seller.id}`}
                >
                  {d.workspace.openSeller}
                </Link>
                <button
                  type="button"
                  className="text-link"
                  disabled={
                    busy ||
                    uncertain ||
                    photoUnresolved ||
                    agreementGuard.locked
                  }
                  onClick={() => {
                    if (
                      busy ||
                      uncertain ||
                      photoUnresolved ||
                      agreementGuard.locked
                    )
                      return
                    if (
                      (hasUnsavedItem || agreementGuard.dirty) &&
                      !window.confirm(d.discardForSellerChange)
                    )
                      return
                    setSeller(null)
                    setLastSaved(null)
                    setRegistered(false)
                    setRegistering(false)
                    setAgreementGuard({ dirty: false, locked: false })
                    next()
                  }}
                >
                  {d.changeSeller}
                </button>
              </div>
            </div>
          )}
          <section className="quick-seller-workspace">
            {seller ? (
              <div
                className="quick-seller-details"
                id="quick-seller-evidence"
                tabIndex={-1}
              >
                {registered && (
                  <p id="quick-seller-saved" tabIndex={-1} role="status">
                    {d.workspace.sellerSaved}
                  </p>
                )}
                {sellerForms && (
                  <QuickSellerAgreement
                    key={`${seller.id}:${agreementRevision}`}
                    tenantId={tenantId}
                    sellerId={seller.id}
                    d={sellerForms.agreements}
                    intake={sellerForms.intake}
                    quick={d}
                    onGuardChange={setAgreementGuard}
                    onReload={reloadAgreement}
                  />
                )}
              </div>
            ) : (
              <>
                <section
                  className="card intake-form quick-seller"
                  hidden={registering}
                  aria-label={d.seller}
                >
                  <div className="quick-seller-search-heading">
                    <h2>{d.workspace.chooseSeller}</h2>
                    {sellerForms && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setRegistering(true)
                          requestAnimationFrame(() =>
                            document.getElementById('seller-name')?.focus(),
                          )
                        }}
                      >
                        {d.newSeller}
                      </Button>
                    )}
                  </div>
                  <QuickSellerPicker
                    focusLabel={scanFocusLabel}
                    tenantId={tenantId}
                    sellers={sellers}
                    total={sellersTotal}
                    onSelect={(selected) => {
                      if (!confirmNavigation()) return
                      setSeller(selected)
                      requestAnimationFrame(() => {
                        if (!window.matchMedia('(pointer: fine)').matches)
                          document
                            .getElementById('quick-selected-seller')
                            ?.focus()
                      })
                    }}
                    d={d}
                  />
                </section>
                {sellerForms && (
                  <div
                    className="quick-seller-registration"
                    hidden={!registering}
                  >
                    <button
                      type="button"
                      className="text-link quick-search-back"
                      disabled={registrationLocked}
                      onClick={() => {
                        setRegistering(false)
                        requestAnimationFrame(() =>
                          document
                            .getElementById('quick-seller-search')
                            ?.focus(),
                        )
                      }}
                    >
                      {d.workspace.backToSearch}
                    </button>
                    <ReceivingPanel
                      tenantId={tenantId}
                      seller={null}
                      d={sellerForms.intake}
                      details={sellerForms.details}
                      changeSellerLabel={d.changeSeller}
                      agreement={agreement}
                      agreements={sellerForms.agreements}
                      leaveUnsaved={d.workspace.leaveSeller}
                      reloadHref="/intake/quick"
                      onLockChange={setRegistrationLocked}
                      onRegistered={(selected) => {
                        setRegistrationLocked(false)
                        requestAnimationFrame(() =>
                          document
                            .getElementById('quick-seller-saved')
                            ?.focus(),
                        )
                        setSeller(selected)
                        setRegistered(true)
                      }}
                      onSelectSeller={(selected) => {
                        setSeller(selected)
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
      <div>
        {seller && !done && (
          <section
            className="card intake-form quick-item"
            aria-label={d.garment}
            aria-busy={busy}
          >
            <h2
              ref={itemHeading}
              tabIndex={-1}
              style={{ scrollMarginTop: '1rem' }}
            >
              {d.garment}
            </h2>
            {termsSummary}
            {lastSaved && (
              <div className="quick-last-saved">
                <div>
                  <p>
                    <Check aria-hidden="true" />
                    <strong>{d.savedNext}</strong>
                  </p>
                  <p>
                    {lastSaved.reference} · {lastSaved.sellerName} ·{' '}
                    {new Intl.NumberFormat(intlLocale(lang), {
                      style: 'currency',
                      currency: lastSaved.price.currency,
                      currencyDisplay: 'code',
                    }).format(Number(lastSaved.price.amount))}
                    {lastSaved.description && ` · ${lastSaved.description}`}
                  </p>
                  {lastSaved.labelQueued && <small>{d.printed}</small>}
                </div>
                <Link
                  className="text-link"
                  href={itemFromListHref(
                    lastSaved.itemId,
                    bagId
                      ? `/intake/bags/${bagId}/inspect`
                      : `/intake/reception/${lastSaved.sessionId}`,
                  )}
                >
                  {d.openItem}
                </Link>
              </div>
            )}
            <form
              className="quick-item-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                if (creatingType) return
                const button = (event.nativeEvent as SubmitEvent).submitter
                void submit(
                  !(button instanceof HTMLButtonElement) ||
                    button.value !== 'review',
                )
              }}
            >
              <div className="quick-essential">
                {questions
                  .filter((q) => q.definition.slug === 'description')
                  .map((q) => question(q.definition))}
                <div className="field quick-price-field">
                  <label htmlFor="quick-price">{d.price}</label>
                  <PriceInput
                    ref={priceInput}
                    currency={currency}
                    locale={lang}
                    id="quick-price"
                    required
                    aria-invalid={invalidPrice || undefined}
                    aria-describedby={
                      invalidPrice ? 'quick-price-error' : undefined
                    }
                    inputMode="decimal"
                    value={price}
                    disabled={priceLocked}
                    onChange={(e) => {
                      rememberPrice(null)
                      setManualPrice(e.target.value)
                    }}
                  />
                  {previousPrice !== null && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={priceLocked}
                      onClick={() => {
                        setManualPrice(previousPrice)
                        rememberPrice(null)
                      }}
                    >
                      {d.similar.undoPrice}
                    </Button>
                  )}
                  {invalidPrice && (
                    <small id="quick-price-error" className="error">
                      {d.priceInvalid}
                    </small>
                  )}
                </div>
              </div>
              {similar && (
                <SimilarItems
                  key={JSON.stringify([
                    tenantId,
                    sellerId,
                    itemSequence,
                    similarText,
                  ])}
                  tenant={tenantId}
                  lang={lang}
                  initial={similarText}
                  price={price}
                  currency={currency}
                  locked={priceLocked}
                  onApply={(value) => {
                    if (priceLocked) return
                    rememberPrice(price)
                    setManualPrice(value)
                  }}
                  d={d.similar}
                />
              )}
              {(hasDetails || visible('internalNote')) && !expectedDetails && (
                <button
                  type="button"
                  className="quick-more text-link"
                  aria-expanded={expanded}
                  disabled={creatingType}
                  onClick={() => setMore(!more)}
                >
                  <span aria-hidden="true">{expanded ? '−' : '+'}</span>{' '}
                  {d.moreDetails}
                  {!expanded &&
                    (internalNote ||
                      effectiveType ||
                      categoryId ||
                      assortment ||
                      questions.some(
                        (q) =>
                          q.definition.slug !== 'description' &&
                          facts[q.definition.slug],
                      )) && <span> · {d.hasDetails}</span>}
                </button>
              )}
              {((hasDetails && expanded) || visible('photo')) && (
                <div
                  className="quick-workspace"
                  data-photo={visible('photo')}
                  data-facts={hasDetails && expanded}
                >
                  {hasDetails && expanded && (
                    <div className="quick-facts">
                      {visible('assortment') && (
                        <div className="field">
                          <label htmlFor="quick-assortment">
                            {d.assortment}
                          </label>
                          <select
                            id="quick-assortment"
                            value={assortment}
                            disabled={busy || !!done || uncertain}
                            onChange={(e) => setAssortment(e.target.value)}
                          >
                            <option value="">{d.noAssortment}</option>
                            {groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {visible('itemType') && (
                        <div className="field">
                          <label htmlFor="quick-item-type">{d.itemType}</label>
                          <select
                            id="quick-item-type"
                            value={itemType ?? ''}
                            disabled={
                              busy || !!done || uncertain || creatingType
                            }
                            onChange={(e) => {
                              if (e.target.value === '__create__')
                                setCreatingType(true)
                              else selectType(e.target.value || null)
                            }}
                            onKeyDown={(event) => {
                              itemTypeEnter.current = event.key === 'Enter'
                            }}
                            onKeyUp={() => {
                              itemTypeEnter.current = false
                            }}
                            onBlur={() => {
                              itemTypeEnter.current = false
                            }}
                          >
                            <option value="">{d.itemTypeNone}</option>
                            {activeTypes.map((t) => (
                              <option key={t.slug} value={t.slug}>
                                {labelOf(t, lang)}
                              </option>
                            ))}
                            {canManageTypes && (
                              <option value="__create__">{d.createType}</option>
                            )}
                          </select>
                        </div>
                      )}
                      {visible('category') && (
                        <div className="field">
                          <label htmlFor="quick-category">{d.category}</label>
                          <select
                            id="quick-category"
                            value={categoryId}
                            disabled={busy || !!done || uncertain}
                            onChange={(e) => {
                              setCategoryId(e.target.value)
                              setCategoryTouched(true)
                            }}
                          >
                            <option value="">{d.noCategory}</option>
                            {categoryOptions.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {visible('itemType') &&
                        creatingType &&
                        canManageTypes && (
                          <CreateItemType
                            compact
                            initiallyOpen
                            initialFields={vocabulary.types
                              .find((t) => t.slug === itemType)
                              ?.attributes.map((a) => a.slug)}
                            tenantId={tenantId}
                            vocabulary={vocabulary}
                            lang={lang}
                            disabled={busy || uncertain}
                            d={d}
                            settings={typeSettings}
                            onClose={closeType}
                            onSelect={(profile) => {
                              setVocabulary((v) => ({
                                ...v,
                                types: [
                                  ...v.types.filter(
                                    (t) => t.slug !== profile.slug,
                                  ),
                                  profile,
                                ],
                              }))
                              setItemType(profile.slug)
                              setCategoryId(profile.suggested_category_id ?? '')
                            }}
                          />
                        )}
                      <div className="quick-fields">
                        {questions
                          .filter((q) => q.definition.slug !== 'description')
                          .map((q) => question(q.definition))}
                      </div>
                    </div>
                  )}
                  {visible('photo') && (
                    <div className="quick-photo-panel">
                      <div className="field quick-photo-field">
                        <label
                          htmlFor="quick-photo"
                          className={`quick-photo-picker${!ready || busy || session || uncertain || photoUnresolved ? ' is-disabled' : ''}${photoUnresolved ? ' is-uncertain' : ''}`}
                        >
                          {photoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={photoUrl} alt={d.photo} />
                          ) : (
                            <>
                              <Camera
                                size={22}
                                strokeWidth={1.5}
                                aria-hidden="true"
                              />
                              <span>{d.addPhoto}</span>
                            </>
                          )}
                        </label>
                        <input
                          id="quick-photo"
                          className="quick-photo-input"
                          ref={fileInput}
                          type="file"
                          accept="image/jpeg,image/png"
                          capture="environment"
                          disabled={
                            !ready ||
                            busy ||
                            !!session ||
                            uncertain ||
                            photoUnresolved
                          }
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            if (file) void onPhoto(file)
                          }}
                        />
                        <small>
                          {assistance ? d.photoHintAi : d.photoHint}
                        </small>
                      </div>
                      {(message || stage === 'uploading') && (
                        <p className="quick-status">
                          {stage === 'uploading' ? d.busy : message}
                        </p>
                      )}
                      {photoError && (
                        <p role="alert" className="error quick-photo-alert">
                          {photoError}
                        </p>
                      )}
                      {photoUnresolved && (
                        // Recovery sits next to the photo it concerns; two actions wrap on a 320px phone.
                        <div className="row wrap">
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void runPhoto()}
                          >
                            {d.retry}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => window.location.reload()}
                          >
                            {d.reload}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {expanded && visible('internalNote') && (
                <div className="field">
                  <label htmlFor="quick-internal-note">{d.internalNote}</label>
                  <textarea
                    id="quick-internal-note"
                    rows={2}
                    maxLength={2000}
                    value={internalNote}
                    disabled={busy || !!done || uncertain}
                    onChange={(e) => setInternalNote(e.target.value)}
                    aria-describedby="quick-internal-note-hint"
                  />
                  <small id="quick-internal-note-hint">
                    {d.internalNoteHint}
                  </small>
                </div>
              )}
              <div className="quick-finish">
                {printers.length > 0 && (
                  <div className="field">
                    <label htmlFor="quick-printer">{d.printer}</label>
                    <select
                      id="quick-printer"
                      value={printerId}
                      disabled={busy || uncertain}
                      onChange={(e) => {
                        setPrinterId(e.target.value)
                        try {
                          localStorage.setItem(PRINTER_KEY, e.target.value)
                        } catch {
                          /* Not remembered. */
                        }
                      }}
                    >
                      <option value="">{d.noPrinter}</option>
                      {printers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <Button
                  // A visible photo whose save is unresolved must not become a
                  // photoless item.
                  disabled={busy || photoUnresolved || creatingType}
                  type="submit"
                  name="afterSave"
                  value="next"
                  onClick={guardTypeEnter}
                  className="quick-submit"
                >
                  {stage === 'saving'
                    ? d.busy
                    : stage === 'printing'
                      ? d.printing
                      : uncertain
                        ? d.retry
                        : d.saveAndNext}
                </Button>
                {!uncertain && (
                  <Button
                    type="submit"
                    name="afterSave"
                    value="review"
                    variant="secondary"
                    className="quick-save-only"
                    disabled={busy || photoUnresolved || creatingType}
                    onClick={guardTypeEnter}
                  >
                    {d.submit}
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="error">
                  {error}
                  {error === errors.AGREEMENT_REQUIRED && (
                    <>
                      {' '}
                      {bagId ? (
                        <Link
                          className="text-link"
                          href={`/intake/sellers/${seller.id}`}
                        >
                          {d.recordAgreement}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="text-link"
                          onClick={reloadAgreement}
                        >
                          {d.recordAgreement}
                        </button>
                      )}
                    </>
                  )}
                </p>
              )}
              {(uncertain || stale) && (
                <div className="row wrap">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => window.location.reload()}
                  >
                    {d.reload}
                  </Button>
                </div>
              )}
            </form>
          </section>
        )}
        {done && (
          <section className="card intake-form quick-done" aria-label={d.done}>
            <h2
              ref={doneHeading}
              tabIndex={-1}
              style={{ scrollMarginTop: '1rem' }}
            >
              <Check aria-hidden="true" />
              {d.done}
            </h2>
            <p>
              <strong>{done.reference}</strong> · {facts.description}
            </p>
            <dl className="quick-confirmation-details">
              <div>
                <dt>{d.seller}</dt>
                <dd>{seller?.name}</dd>
              </div>
              {done.price && (
                <div>
                  <dt>{d.price}</dt>
                  <dd>
                    {new Intl.NumberFormat(intlLocale(lang), {
                      style: 'currency',
                      currency: done.price.currency,
                      currencyDisplay: 'code',
                    }).format(Number(done.price.amount))}
                  </dd>
                </div>
              )}
            </dl>
            {!done.price && <p>{d.savedPriceUnavailable}</p>}
            {message && <p role={printIssue ? 'alert' : 'status'}>{message}</p>}
            {(printIssue || stage === 'printing') && (
              <div className="row wrap">
                {printIssue !== 'refused' && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void runPrint()}
                  >
                    {busy ? d.busy : d.retryPrint}
                  </Button>
                )}
                {printIssue === 'refused' && (
                  <Button
                    variant="secondary"
                    onClick={() => window.location.reload()}
                  >
                    {d.reload}
                  </Button>
                )}
                <Link
                  className="btn btn-secondary"
                  href={`/settings?tab=printing&job=${done.printJobId}#selected-print-job`}
                >
                  {d.openPrintQueue}
                </Link>
              </div>
            )}
            {/* Two actions must fit a 320px phone: wrap instead of pushing the page sideways. */}
            <div className="row wrap">
              <Button onClick={next} disabled={busy}>
                {d.next}
              </Button>
              <Link
                className="btn btn-secondary"
                href={itemFromListHref(
                  done.itemId,
                  bagId
                    ? `/intake/bags/${bagId}/inspect`
                    : `/intake/reception/${done.sessionId}`,
                )}
              >
                {d.openItem}
              </Link>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
