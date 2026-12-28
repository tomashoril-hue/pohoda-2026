'use client'

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import Link from 'next/link'
import { BrowserQRCodeReader } from '@zxing/browser'
import jsQR from 'jsqr'
import {
  applyOfflineSnapshotDelta,
  applyOfflineSyncResults,
  cancelLastOfflineIssue,
  getOrCreateOfflineDeviceId,
  listCachedIssued,
  listOfflinePendingEvents,
  listOfflineSnapshots,
  processOfflineIssueQr,
  recordServerIssuedInOfflineSnapshot,
  recordServerCancelledInOfflineSnapshot,
  queueOfflineIssuedCancellation,
  saveOfflineSnapshotPayload,
  type OfflineServerCancellation,
  type OfflineIssueScanResult
} from '@/lib/offlineIssueDb'

type Meal = 'OBED' | 'VECERA'
type Tone = 'success' | 'error' | 'warning'

type ScanItem = {
  id: string
  itemType?: 'INDIVIDUAL' | 'BULK'
  typJedla: string
  status: string
  tone: Tone
  message: string
  personName: string
  email: string
  choice: string
  method: string
  groupName: string
  issuedId: string
  issuedAt: string
  personId?: string
  offlineServerIssued?: boolean
  detail?: string
  summary?: {
    MASO: number
    VEGE: number
    DIETA: number
    NEZADANE?: number
  }
  children?: ScanItem[]
}

type ActiveIssue = {
  id: string
  groupName: string
  typJedla: string
  status: string
  validAfter: string
}

type ChoiceSummary = {
  MASO: number
  VEGE: number
  DIETA: number
  NEZADANE?: number
}

type BulkIssueOption = {
  id: string
  groupId: string
  groupName: string
  count: number
  summary: ChoiceSummary
  includesScannedPerson: boolean
}

type IssueDecision = {
  qrCode: string
  personName: string
  email: string
  choice: string
  individual: {
    available: boolean
    alreadyIssued: boolean
    hasEntitlement: boolean
  }
  bulkIssues: BulkIssueOption[]
}

type ChoiceStats = {
  total: number
  issued: number
}

type MealStats = {
  total: number
  issued: number
  MASO: ChoiceStats
  VEGE: ChoiceStats
  DIETA: ChoiceStats
  NEZADANE: ChoiceStats
}

type IssueReportType = 'ISSUED' | 'UNISSUED' | 'ENTITLED' | 'CANCELLED'

type IssueReportRow = {
  userId: string
  name: string
  email: string
  groupName: string
  sectionName?: string
  sourceName?: string
  choice: string
  issuedAt?: string
  method?: string
}

type IssueReport = {
  type: IssueReportType
  datum: string
  meal: Meal
  rows: IssueReportRow[]
  summary: {
    total: number
    MASO: number
    VEGE: number
    DIETA: number
    NEZADANE: number
  }
}

function emptyMealStats(issued = 0): MealStats {
  return {
    total: 0,
    issued,
    MASO: { total: 0, issued: 0 },
    VEGE: { total: 0, issued: 0 },
    DIETA: { total: 0, issued: 0 },
    NEZADANE: { total: 0, issued: 0 }
  }
}

function formatTime(value: string) {
  if (!value) return ''

  try {
    return new Intl.DateTimeFormat('sk-SK', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(new Date(value))
  } catch {
    return value
  }
}

function formatIssueDate(value: string) {
  if (!value) return ''

  try {
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(year, month - 1, day)

    return new Intl.DateTimeFormat('sk-SK', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date)
  } catch {
    return value
  }
}

function mealLabel(value: string) {
  if (value === 'VECERA') return 'VEČERA'
  return 'OBED'
}

function choiceLabel(value: string) {
  if (value === 'BEZ_ZAUJMU') return 'ODHLÁSENÉ'
  if (value === 'DIETA') return 'DIÉTA'
  if (value === 'NEZADANE') return 'NEZADANÉ'
  if (value === 'VEGE') return 'VEGE'
  if (value === 'MASO') return 'MASO'
  return '-'
}

function methodLabel(value: string) {
  if (value === 'HROMADNE') return 'HROMADNE'
  if (value === 'INDIVIDUALNE') return 'INDIVIDUÁLNE'
  return ''
}

function scanFlashColor(tone: Tone) {
  if (tone === 'success') return '#22c55e'
  if (tone === 'warning') return '#f59e0b'
  return '#ef4444'
}

function scanRibbonColor(tone: Tone) {
  if (tone === 'success') return '#16a34a'
  return '#dc2626'
}

function scanFlashLabel(tone: Tone) {
  if (tone === 'success') return 'VYDANÉ'
  if (tone === 'warning') return 'ROZPOZNANÉ'
  return 'ZAMIETNUTÉ'
}

function scanRibbonLabel(item: ScanItem) {
  if (item.method === 'HROMADNE' && item.status === 'ISSUED') return 'HROMADNÝ'
  if (item.status === 'ALREADY_ISSUED') return 'UŽ VYDANÉ'
  if (item.status === 'ISSUE_DECISION_REQUIRED') return 'HROMADNÝ'
  if (item.tone === 'success') return 'VYDANÉ'
  if (item.tone === 'warning') return 'UŽ VYDANÉ'
  return 'STOP'
}

function scanRibbonDetail(item: ScanItem) {
  const summary = item.summary
  const counts = summary
    ? [
        summary.MASO ? `${summary.MASO} x MASO` : '',
        summary.VEGE ? `${summary.VEGE} x VEGE` : '',
        summary.DIETA ? `${summary.DIETA} x DIÉTA` : '',
        summary.NEZADANE ? `${summary.NEZADANE} x NEZADANÉ` : ''
      ].filter(Boolean).join(' · ')
    : ''

  if (item.method === 'HROMADNE' && counts) return counts
  if (item.status === 'ISSUE_DECISION_REQUIRED') return 'Vyber spôsob výdaja'

  const name = item.personName || item.email || ''
  const choice = item.choice ? choiceLabel(item.choice) : ''
  return [name, choice].filter(Boolean).join(' · ') || item.message
}

function issueStatusLabel(value: string) {
  if (value === 'READY') return 'aktívna'
  if (value === 'WAITING') return 'čaká'
  return value.toLowerCase()
}

function toneOf(status: string, ok: boolean): Tone {
  if (ok) return 'success'
  if (status === 'ALREADY_ISSUED') return 'warning'
  return 'error'
}

function historyStatusLabel(item: ScanItem) {
  if (item.status === 'ISSUED' && item.method === 'HROMADNE') {
    return 'Vydané hromadne'
  }

  return item.message
}

function historyDetail(item: ScanItem) {
  if (item.detail) return item.detail

  const name = item.personName || item.email || '-'

  if (item.method === 'HROMADNE') {
    const summary = item.summary
    const counts = summary
      ? [
          summary.MASO ? `${summary.MASO} x MASO` : '',
          summary.VEGE ? `${summary.VEGE} x VEGE` : '',
          summary.DIETA ? `${summary.DIETA} x DIÉTA` : '',
          summary.NEZADANE ? `${summary.NEZADANE} x NEZADANÉ` : ''
        ].filter(Boolean).join(' · ')
      : ''

    const group = item.groupName
      ? `${item.groupName} (hromadný výdaj)`
      : 'Hromadný výdaj'

    return `${name} · ${group}${counts ? ` · ${counts}` : ''}`
  }

  return `${name}${item.choice ? ` · 1 x ${choiceLabel(item.choice)}` : ''}`
}

function changedIssueDetail(items: ScanItem[], nextChoices: Record<string, string>) {
  const changes = items.map(item => {
    const name = item.personName || item.email || 'Bez mena'
    const from = choiceLabel(item.choice || 'NEZADANE')
    const to = choiceLabel(nextChoices[item.issuedId] || 'NEZADANE')

    return { name, from, to }
  })

  if (changes.length <= 5) {
    return changes
      .map(change => `${change.name}: ${change.from} → ${change.to}`)
      .join(' · ')
  }

  const counts = new Map<string, number>()

  changes.forEach(change => {
    const key = `${change.from} → ${change.to}`
    counts.set(key, (counts.get(key) || 0) + 1)
  })

  return Array.from(counts.entries())
    .map(([change, count]) => `${change}: ${count}`)
    .join(' · ')
}

function personCountLabel(count: number) {
  if (count === 1) return '1 osoba'
  if (count >= 2 && count <= 4) return `${count} osoby`
  return `${count} osôb`
}

function choiceSummaryLabel(summary: ChoiceSummary) {
  return [
    summary.MASO ? `${summary.MASO} x MASO` : '',
    summary.VEGE ? `${summary.VEGE} x VEGE` : '',
    summary.DIETA ? `${summary.DIETA} x DIÉTA` : '',
    summary.NEZADANE ? `${summary.NEZADANE} x NEZADANÉ` : ''
  ].filter(Boolean).join(' · ')
}

function decisionRibbonDetail(decision: IssueDecision) {
  const firstBulkIssue = decision.bulkIssues[0]
  if (!firstBulkIssue) return 'Vyber spôsob výdaja'

  const counts = choiceSummaryLabel(firstBulkIssue.summary)
  return counts || personCountLabel(firstBulkIssue.count)
}

function reportTypeLabel(type: IssueReportType) {
  if (type === 'UNISSUED') return 'Nevydané jedlá'
  if (type === 'ENTITLED') return 'Všetky platné jedlá'
  if (type === 'CANCELLED') return 'Odhlásené jedlá'
  return 'Vydané jedlá'
}

function reportTypeHint(type: IssueReportType) {
  if (type === 'UNISSUED') return 'Mali platný nárok, nie sú odhlásení a ešte neboli vydaní.'
  if (type === 'ENTITLED') return 'Všetci ľudia so započítateľným nárokom na vybraný deň.'
  if (type === 'CANCELLED') return 'Štatistický zoznam ľudí, ktorí si jedlo odhlásili.'
  return 'Zoznam ľudí, ktorým už bolo jedlo vydané.'
}

function groupIssueReportRows(rows: IssueReportRow[]) {
  const sections: Array<{ name: string; rows: IssueReportRow[] }> = []
  const sectionByName = new Map<string, { name: string; rows: IssueReportRow[] }>()

  rows.forEach(row => {
    const name = row.sectionName || row.groupName || 'Nezaradený'
    let section = sectionByName.get(name)

    if (!section) {
      section = { name, rows: [] }
      sectionByName.set(name, section)
      sections.push(section)
    }

    section.rows.push(row)
  })

  return sections
}

function makeCanvasImage(video: HTMLVideoElement, canvas: HTMLCanvasElement, maxWidth = 720) {
  const videoWidth = video.videoWidth || 1280
  const videoHeight = video.videoHeight || 720
  const scale = Math.min(1, maxWidth / videoWidth)
  const width = Math.max(1, Math.round(videoWidth * scale))
  const height = Math.max(1, Math.round(videoHeight * scale))

  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  ctx.drawImage(video, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

function thresholdImage(imageData: ImageData) {
  const source = imageData.data
  const output = new Uint8ClampedArray(source.length)
  let total = 0
  const pixels = source.length / 4

  for (let index = 0; index < source.length; index += 4) {
    total += source[index] * 0.299 + source[index + 1] * 0.587 + source[index + 2] * 0.114
  }

  const threshold = total / pixels

  for (let index = 0; index < source.length; index += 4) {
    const luminance = source[index] * 0.299 + source[index + 1] * 0.587 + source[index + 2] * 0.114
    const value = luminance >= threshold ? 255 : 0
    output[index] = value
    output[index + 1] = value
    output[index + 2] = value
    output[index + 3] = 255
  }

  return output
}

function makeScanId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function offlineMethodLabel(value?: string) {
  if (value === 'REGISTRATION_GROUP_BULK') return 'HROMADNE'
  if (value === 'INDIVIDUAL') return 'INDIVIDUALNE'
  return String(value || '')
}

function offlineResultToScanItem(result: OfflineIssueScanResult, typJedla: Meal): ScanItem {
  return {
    id: makeScanId(),
    typJedla,
    status: result.status || (result.ok ? 'ISSUED' : 'ERROR'),
    tone: result.tone || (result.ok ? 'success' : 'error'),
    message: result.message || 'Offline výdaj sa nepodarilo spracovať.',
    personName: result.personName || '',
    email: '',
    choice: result.choice || '',
    method: offlineMethodLabel(result.method),
    groupName: result.groupName || '',
    issuedId: '',
    issuedAt: new Date().toISOString(),
    summary: result.summary ? { ...result.summary, NEZADANE: 0 } : undefined
  }
}

const ONLINE_SCAN_TIMEOUT_MS = 2200
const NETWORK_RECOVERY_TIMEOUT_MS = 5000
const OFFLINE_REQUEST_TIMEOUT_MS = 1800
const NETWORK_RECOVERY_INITIAL_DELAY_MS = 2000
const NETWORK_RECOVERY_MAX_DELAY_MS = 15000

async function fetchJsonWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController()
  let timeoutId = 0
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      controller.abort()
      reject(new Error('Sieťová požiadavka vypršala.'))
    }, timeoutMs)
  })
  const request = (async () => {
    const response = await fetch(input, { ...init, signal: controller.signal })
    const data = await response.json().catch(() => null)
    return { response, data }
  })()

  try {
    return await Promise.race([request, timeout])
  } finally {
    window.clearTimeout(timeoutId)
    controller.abort()
  }
}

export default function VydajStravyClient({
  actorName,
  initialDate,
  initialMeal,
  issueMode,
  canPrepareOfflineIssue,
  activeIssues
}: {
  actorName: string
  initialDate: string
  initialMeal: string
  issueMode: 'FULL' | 'BASIC'
  canPrepareOfflineIssue: boolean
  activeIssues: ActiveIssue[]
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const printSearchInputRef = useRef<HTMLInputElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const scanLoopRef = useRef<number | null>(null)
  const zxingReaderRef = useRef<BrowserQRCodeReader | null>(null)
  const cancelledRef = useRef(false)
  const busyRef = useRef(false)
  const lastScanTextRef = useRef('')
  const lastScanTimeRef = useRef(0)
  const scanAttemptRef = useRef(0)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const decisionOpenRef = useRef(false)
  const datumRef = useRef(initialDate)
  const typJedlaRef = useRef<Meal>(initialMeal === 'VECERA' ? 'VECERA' : 'OBED')
  const offlineSyncPromiseRef = useRef<Promise<boolean> | null>(null)
  const offlineSnapshotDownloadRef = useRef(false)
  const recoverNetworkRef = useRef<() => void>(() => undefined)
  const networkRecoveryTimerRef = useRef<number | null>(null)
  const networkRecoveryInFlightRef = useRef(false)
  const networkRecoveryDelayRef = useRef(NETWORK_RECOVERY_INITIAL_DELAY_MS)
  const networkProbePromiseRef = useRef<Promise<boolean> | null>(null)
  const probeNetworkRef = useRef<() => Promise<boolean>>(async () => false)
  const submitQrRef = useRef<((manualValue?: string, issueAction?: 'INDIVIDUAL' | 'BULK', bulkIssueId?: string) => Promise<void>) | null>(null)
  const refreshPrintListRef = useRef<((overrides?: { search?: string; page?: number; pageSize?: number; scope?: 'MINE' | 'ALL' }) => Promise<void>) | null>(null)
  const printSearchRef = useRef('')
  const scannerSuppressUntilRef = useRef(0)
  const scannerKeyBufferRef = useRef({ value: '', firstAt: 0, lastAt: 0, printSearchBefore: null as string | null })
  const printLoadingKeysRef = useRef<Set<string>>(new Set())

  const [datum, setDatum] = useState(initialDate)
  const [typJedla, setTypJedla] = useState<Meal>(initialMeal === 'VECERA' ? 'VECERA' : 'OBED')
  const [qrValue, setQrValue] = useState('')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraReady, setCameraReady] = useState(false)
  const [cameraStatus, setCameraStatus] = useState('Kamera je vypnutá.')
  const [torchAvailable, setTorchAvailable] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [torchChanging, setTorchChanging] = useState(false)
  const [scanFlash, setScanFlash] = useState<Tone | null>(null)
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<ScanItem[]>([])
  const [successCount, setSuccessCount] = useState(0)
  const [errorCount, setErrorCount] = useState(0)
  const [mealStats, setMealStats] = useState<Record<Meal, MealStats>>({
    OBED: emptyMealStats(),
    VECERA: emptyMealStats()
  })
  const [statsOpen, setStatsOpen] = useState(false)
  const [statsLoading, setStatsLoading] = useState(false)
  const [statsError, setStatsError] = useState('')
  const [recentIssued, setRecentIssued] = useState<ScanItem[]>([])
  const [selectedCancelIds, setSelectedCancelIds] = useState<string[]>([])
  const [editChoices, setEditChoices] = useState<Record<string, string>>({})
  const [cancelLoading, setCancelLoading] = useState(false)
  const [editLoading, setEditLoading] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [printOpen, setPrintOpen] = useState(false)
  const [printLoadingIds, setPrintLoadingIds] = useState<string[]>([])
  const [printMessage, setPrintMessage] = useState('')
  const [printMessageType, setPrintMessageType] = useState<Tone>('success')
  const [printSearch, setPrintSearch] = useState('')
  const [printPage, setPrintPage] = useState(1)
  const [printPageSize, setPrintPageSize] = useState(20)
  const [printTotal, setPrintTotal] = useState(0)
  const [printListLoading, setPrintListLoading] = useState(false)
  const [printScope, setPrintScope] = useState<'MINE' | 'ALL'>('MINE')
  const [printControlLoading, setPrintControlLoading] = useState('')
  const [reportsOpen, setReportsOpen] = useState(false)
  const [reportType, setReportType] = useState<IssueReportType>('UNISSUED')
  const [reportDate, setReportDate] = useState(initialDate)
  const [reportMeal, setReportMeal] = useState<Meal>(initialMeal === 'VECERA' ? 'VECERA' : 'OBED')
  const [reportData, setReportData] = useState<IssueReport | null>(null)
  const [reportLoading, setReportLoading] = useState(false)
  const [reportPrinting, setReportPrinting] = useState(false)
  const [reportMessage, setReportMessage] = useState('')
  const [reportMessageType, setReportMessageType] = useState<Tone>('success')
  const [issueDecision, setIssueDecision] = useState<IssueDecision | null>(null)
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine)
  const [offlineNotice, setOfflineNotice] = useState('')
  const [, setOfflineSyncing] = useState(false)
  const [offlineSnapshotLoading, setOfflineSnapshotLoading] = useState(false)
  const [isMobile, setIsMobile] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const flashTimerRef = useRef<number | null>(null)

  const fullMode = issueMode === 'FULL'
  const lastItem = history[0] || null
  const showManualQrControls = !isMobile || !cameraOpen
  const selectedCancelTopItems = recentIssued.filter(item => selectedCancelIds.includes(item.issuedId))
  const selectedCancelChildItems = recentIssued.flatMap(item => {
    if (!item.children?.length || selectedCancelIds.includes(item.issuedId)) return []

    return item.children.filter(child => selectedCancelIds.includes(child.issuedId))
  })
  const selectedCancelItems = [...selectedCancelTopItems, ...selectedCancelChildItems]
  const printPageCount = Math.max(1, Math.ceil(printTotal / printPageSize))
  const editableIssuedItems = recentIssued.flatMap(item => item.children?.length ? item.children : [item])
  const changedChoiceCount = editableIssuedItems.filter(item => {
    const nextChoice = editChoices[item.issuedId]
    return nextChoice && nextChoice !== item.choice
  }).length

  const focusQrInputIfSafe = (delay = 70) => {
    return window.setTimeout(() => {
      if (printOpen) return

      const activeElement = document.activeElement
      const isTypingElsewhere =
        activeElement instanceof HTMLElement &&
        activeElement !== inputRef.current &&
        (
          activeElement.isContentEditable ||
          activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          activeElement.tagName === 'SELECT'
        )

      if (isTypingElsewhere) return
      if (isMobile && cameraOpen) return

      inputRef.current?.focus()
    }, delay)
  }

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 100)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) {
        window.clearTimeout(flashTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const query = window.matchMedia('(max-width: 720px)')
    const updateMobileState = () => setIsMobile(query.matches)

    updateMobileState()

    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', updateMobileState)
      return () => query.removeEventListener('change', updateMobileState)
    }

    query.addListener(updateMobileState)
    return () => query.removeListener(updateMobileState)
  }, [])

  useEffect(() => {
    if (!printOpen) return

    const bodyOverflow = document.body.style.overflow
    const htmlOverscrollBehavior = document.documentElement.style.overscrollBehavior

    document.body.style.overflow = 'hidden'
    document.documentElement.style.overscrollBehavior = 'none'

    return () => {
      document.body.style.overflow = bodyOverflow
      document.documentElement.style.overscrollBehavior = htmlOverscrollBehavior
    }
  }, [printOpen])

  const triggerScanFlash = (tone: Tone) => {
    if (flashTimerRef.current) {
      window.clearTimeout(flashTimerRef.current)
    }

    setScanFlash(tone)
    flashTimerRef.current = window.setTimeout(() => {
      setScanFlash(null)
      flashTimerRef.current = null
    }, 360)
  }

  const updateDatum = (value: string) => {
    datumRef.current = value
    setDatum(value)
  }

  const updateTypJedla = (value: Meal) => {
    typJedlaRef.current = value
    setTypJedla(value)
  }

  const playBeep = (type: 'ok' | 'error') => {
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext

      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContextClass()
      }

      const ctx = audioCtxRef.current
      void ctx.resume?.()
      const oscillator = ctx.createOscillator()
      const filter = ctx.createBiquadFilter()
      const gain = ctx.createGain()

      oscillator.type = type === 'ok' ? 'square' : 'sawtooth'
      oscillator.frequency.setValueAtTime(type === 'ok' ? 1320 : 185, ctx.currentTime)
      if (type === 'error') {
        oscillator.frequency.exponentialRampToValueAtTime(115, ctx.currentTime + 0.24)
      }

      const duration = type === 'ok' ? 0.14 : 0.32
      const peak = type === 'ok' ? 0.9 : 0.82

      filter.type = type === 'ok' ? 'highpass' : 'lowpass'
      filter.frequency.value = type === 'ok' ? 620 : 540

      gain.gain.setValueAtTime(0.0001, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(peak, ctx.currentTime + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration)

      oscillator.connect(filter)
      filter.connect(gain)
      gain.connect(ctx.destination)
      oscillator.start(ctx.currentTime)
      oscillator.stop(ctx.currentTime + duration + 0.02)
    } catch {
      // zvuk nemusí byť dostupný
    }

    try {
      if (navigator.vibrate) {
        navigator.vibrate(type === 'ok' ? 70 : [90, 60, 90])
      }
    } catch {
      // vibrácia nemusí byť dostupná
    }
  }

  const stopCamera = () => {
    cancelledRef.current = true

    if (scanLoopRef.current) {
      window.clearTimeout(scanLoopRef.current)
      scanLoopRef.current = null
    }

    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    zxingReaderRef.current = null

    if (videoRef.current) {
      videoRef.current.srcObject = null
    }

    setCameraReady(false)
    setTorchAvailable(false)
    setTorchOn(false)
    setTorchChanging(false)
    setScanFlash(null)
    setCameraStatus('Kamera je vypnutá.')
  }

  const getCameraVideoTrack = () => {
    return streamRef.current?.getVideoTracks?.()[0] || null
  }

  const updateTorchSupport = () => {
    const track = getCameraVideoTrack() as any
    const capabilities = track?.getCapabilities?.()
    setTorchAvailable(Boolean(capabilities?.torch))
  }

  const setCameraTorch = async (enabled: boolean) => {
    const track = getCameraVideoTrack() as any

    if (!track?.applyConstraints) {
      setTorchAvailable(false)
      setTorchOn(false)
      setCameraStatus('Svetlo nie je na tomto zariadení dostupné.')
      return
    }

    setTorchChanging(true)

    try {
      await track.applyConstraints({
        advanced: [{ torch: enabled }]
      })

      setTorchOn(enabled)
      setCameraStatus(enabled ? 'Svetlo je zapnuté. Skenujte QR kódy postupne.' : 'Svetlo je vypnuté. Skenujte QR kódy postupne.')
    } catch {
      setTorchAvailable(false)
      setTorchOn(false)
      setCameraStatus('Svetlo nie je na tomto zariadení dostupné.')
    } finally {
      setTorchChanging(false)
    }
  }

  const tryZxingQr = () => {
    const video = videoRef.current
    if (!video || video.readyState < 2) return ''

    try {
      if (!zxingReaderRef.current) {
        zxingReaderRef.current = new BrowserQRCodeReader()
      }

      const result = zxingReaderRef.current.decode(video)
      return String(result?.getText?.() || '').trim()
    } catch {
      return ''
    }
  }

  const tryPreprocessedQr = () => {
    const video = videoRef.current
    const canvas = canvasRef.current

    if (!video || !canvas || video.readyState < 2) return ''

    const image = makeCanvasImage(video, canvas)
    if (!image) return ''

    const processed = thresholdImage(image)
    const result = jsQR(processed, image.width, image.height, { inversionAttempts: 'attemptBoth' })

    return String(result?.data || '').trim()
  }

  const scanCameraFrame = async () => {
    if (cancelledRef.current || decisionOpenRef.current || busyRef.current) return

    scanAttemptRef.current += 1

    let value = tryZxingQr()

    if (!value && scanAttemptRef.current % 3 === 0) {
      value = tryPreprocessedQr()
    }

    if (!value) return

    const nowMs = Date.now()

    if (nowMs - lastScanTimeRef.current < 300) return

    if (
      lastScanTextRef.current === value &&
      nowMs - lastScanTimeRef.current < 2500
    ) {
      return
    }

    lastScanTextRef.current = value
    lastScanTimeRef.current = nowMs

    await submitQr(value)
  }

  const scheduleCameraScan = () => {
    if (cancelledRef.current) return

    scanLoopRef.current = window.setTimeout(async () => {
      await scanCameraFrame()
      scheduleCameraScan()
    }, 80)
  }

  const startCamera = async () => {
    setCameraReady(false)
    setTorchAvailable(false)
    setTorchOn(false)
    setTorchChanging(false)
    setCameraStatus('Spúšťam kameru...')
    cancelledRef.current = false

    try {
      if (!videoRef.current) {
        setCameraStatus('Video nie je pripravené.')
        return
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      })

      streamRef.current = stream
      videoRef.current.srcObject = stream
      await videoRef.current.play()

      scanAttemptRef.current = 0
      setCameraReady(true)
      updateTorchSupport()
      setCameraStatus('Kamera je zapnutá. Skenujte QR kódy postupne.')
      scheduleCameraScan()
    } catch (err: any) {
      setCameraReady(false)
      setCameraStatus(err?.message || 'Kamera sa nepodarila zapnúť. Použi manuálne pole.')
      focusQrInputIfSafe(80)
    }
  }

  useEffect(() => {
    if (!cameraOpen) {
      stopCamera()
      return
    }

    startCamera()

    return () => stopCamera()
  }, [cameraOpen])

  const addHistory = (item: ScanItem) => {
    setHistory(prev => [item, ...prev].slice(0, 24))
  }

  const refreshRecentIssuedInBackground = () => {
    if (!fullMode) return

    const refresh = printOpen ? refreshPrintList() : refreshRecentIssued()

    refresh.catch(() => {
      // Obnova prehľadov nesmie blokovať ďalšie skenovanie.
    })
  }

  const refreshRecentIssued = async (options?: { printMode?: boolean; search?: string; page?: number; pageSize?: number; scope?: 'MINE' | 'ALL' }) => {
    const currentDatum = datumRef.current
    const currentTypJedla = typJedlaRef.current

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const cachedRows = await listCachedIssued(currentDatum, currentTypJedla).catch(() => [])
      const cachedIssues = new Map<string, {
        mode: 'INDIVIDUAL' | 'BULK'
        issuedAt: string
        groupKey?: string
        people: Map<string, (typeof cachedRows)[number]>
      }>()

      cachedRows.forEach(row => {
        const hasServerIssueMarker = row.localIssuedEventId === 'server-issued' || row.localIssuedEventId.startsWith('server-issued:')
        const records = hasServerIssueMarker && row.serverIssuedRecords?.length
          ? row.serverIssuedRecords
          : [{
              issuedId: `legacy:${row.personId}`,
              issuedAt: row.updatedAt,
              mode: 'INDIVIDUAL' as const
            }]

        records.forEach(record => {
          const issueKey = record.mode === 'BULK' && record.groupKey
            ? `bulk:${record.groupKey}`
            : `individual:${record.issuedId}:${row.personId}`
          const existing = cachedIssues.get(issueKey) || {
            mode: record.mode,
            issuedAt: record.issuedAt,
            groupKey: record.groupKey,
            people: new Map<string, (typeof cachedRows)[number]>()
          }
          existing.people.set(row.personId, row)
          cachedIssues.set(issueKey, existing)
        })
      })

      const cachedItems: ScanItem[] = Array.from(cachedIssues.entries()).flatMap(([issueKey, issue]) => {
        const people = Array.from(issue.people.values())
        const children: ScanItem[] = people.map(row => {
          const hasServerIssueMarker = row.localIssuedEventId === 'server-issued' || row.localIssuedEventId.startsWith('server-issued:')
          const cachedRecord = hasServerIssueMarker ? row.serverIssuedRecords?.find(record => {
            return issue.mode === 'BULK'
              ? `bulk:${record.groupKey}` === issueKey
              : `individual:${record.issuedId}:${row.personId}` === issueKey
          }) : undefined

          return {
            id: `cached:${issueKey}:${row.personId}`,
            itemType: 'INDIVIDUAL',
            typJedla: currentTypJedla,
            status: 'ISSUED',
            tone: 'success',
            message: 'Vydané',
            personName: row.fullName || 'Bez mena',
            email: '',
            choice: row.choice,
            method: issue.mode === 'BULK' ? 'HROMADNE' : 'INDIVIDUALNE',
            groupName: row.registrationGroupName,
            issuedId: cachedRecord?.issuedId && !cachedRecord.issuedId.startsWith('legacy:')
              ? cachedRecord.issuedId
              : `cached:${issueKey}:${row.personId}`,
            issuedAt: issue.issuedAt || row.updatedAt,
            personId: row.personId,
            offlineServerIssued: true
          }
        })

        if (issue.mode === 'BULK') {
          const first = people[0]
          const groupName = first?.mode === 'GROUP_ISSUE'
            ? first.issueTitle || first.registrationGroupName || 'Hromadný výdaj'
            : first?.registrationGroupName || 'Hromadný výdaj'
          const summary = children.reduce((counts, child) => {
            const choice = child.choice === 'MASO' || child.choice === 'VEGE' || child.choice === 'DIETA' ? child.choice : 'NEZADANE'
            counts[choice] += 1
            return counts
          }, { MASO: 0, VEGE: 0, DIETA: 0, NEZADANE: 0 })

          return {
            id: `cached:${issueKey}`,
            itemType: 'BULK',
            typJedla: currentTypJedla,
            status: 'ISSUED',
            tone: 'success',
            message: 'Vydané hromadne',
            personName: groupName,
            email: '',
            choice: '',
            method: 'HROMADNE',
            groupName,
            issuedId: `cached:${issueKey}`,
            issuedAt: issue.issuedAt || children[0]?.issuedAt || '',
            summary,
            children,
            offlineServerIssued: true
          }
        }

        return children
      })

      setRecentIssued(cachedItems)
      setEditChoices(Object.fromEntries(cachedItems.flatMap(item => item.children?.length ? item.children : [item]).map(item => [item.issuedId, item.choice || ''])))
      setSelectedCancelIds(prev => prev.filter(id => cachedItems.some(item => item.issuedId === id || item.children?.some(child => child.issuedId === id))))
      if (options?.printMode) {
        setPrintTotal(cachedItems.length)
        setPrintPage(1)
        setPrintPageSize(options.pageSize || printPageSize)
        setPrintListLoading(false)
      }
      return
    }

    const search = (options?.search || '').trim()
    const nextPage = options?.page || 1
    const nextPageSize = options?.pageSize || printPageSize
    const params = new URLSearchParams({
      datum: currentDatum,
      typJedla: currentTypJedla
    })

    if (options?.printMode) {
      params.set('page', String(nextPage))
      params.set('pageSize', String(nextPageSize))
      if (search) {
        params.set('q', search)
      } else if ((options.scope || 'MINE') === 'MINE') {
        params.set('mineOnly', '1')
      }
    }

    if (options?.printMode) setPrintListLoading(true)
    const res = await fetch(`/api/vydaj-stravy/recent?${params.toString()}`)
    const json = await res.json().catch(() => ({}))

    if (!res.ok || !json.ok) {
      if (options?.printMode) {
        setPrintTotal(0)
        setRecentIssued([])
        setPrintListLoading(false)
      }
      return
    }

    const items: ScanItem[] = (json.items || []).map((item: any) => ({
      id: item.issuedId,
      itemType: item.itemType || 'INDIVIDUAL',
      typJedla: item.typJedla,
      status: 'ISSUED',
      tone: 'success',
      message: item.method === 'HROMADNE' ? 'Vydané hromadne' : 'Vydané',
      personName: item.personName || '',
      personId: item.personId || '',
      offlineServerIssued: true,
      email: item.email || '',
      choice: item.choice || '',
      method: item.method || '',
      groupName: item.groupName || '',
      issuedId: item.issuedId || '',
      issuedAt: item.issuedAt || '',
      summary: item.summary || undefined,
      children: (item.children || []).map((child: any) => ({
        id: child.issuedId,
        itemType: 'INDIVIDUAL',
        typJedla: child.typJedla,
        status: 'ISSUED',
        tone: 'success',
        message: child.method === 'HROMADNE' ? 'Vydané hromadne' : 'Vydané',
        personName: child.personName || '',
        personId: child.personId || '',
        offlineServerIssued: true,
        email: child.email || '',
        choice: child.choice || '',
        method: child.method || '',
        groupName: child.groupName || '',
        issuedId: child.issuedId || '',
        issuedAt: child.issuedAt || ''
      }))
    }))
    const editableItems = items.flatMap(item => item.children?.length ? item.children : [item])

    setRecentIssued(items)
    if (options?.printMode) {
      setPrintTotal(Number(json.meta?.total || items.length || 0))
      setPrintPage(Number(json.meta?.page || nextPage))
      setPrintPageSize(Number(json.meta?.pageSize || nextPageSize))
      setPrintListLoading(false)
    }
    setEditChoices(Object.fromEntries(editableItems.map(item => [item.issuedId, item.choice || ''])))
    setSelectedCancelIds(prev => prev.filter(id => items.some(item => item.issuedId === id)))
  }

  useEffect(() => {
    if (cancelOpen) {
      void refreshRecentIssued()
    }
  }, [online, cancelOpen, datum, typJedla])

  const openPrintModal = async () => {
    setPrintOpen(true)
    setPrintMessage('')
    printSearchRef.current = ''
    setPrintSearch('')
    setPrintScope('MINE')
    setPrintPage(1)
    setPrintTotal(0)
    setRecentIssued([])
    setSelectedCancelIds([])
    setPrintListLoading(true)
    await refreshRecentIssued({ printMode: true, search: '', page: 1, pageSize: printPageSize, scope: 'MINE' })
  }

  const refreshPrintList = async (overrides?: { search?: string; page?: number; pageSize?: number; scope?: 'MINE' | 'ALL' }) => {
    const nextSearch = overrides?.search ?? printSearch
    const nextPage = overrides?.page ?? printPage
    const nextPageSize = overrides?.pageSize ?? printPageSize
    const nextScope = overrides?.scope ?? printScope
    await refreshRecentIssued({
      printMode: true,
      search: nextSearch,
      page: nextPage,
      pageSize: nextPageSize,
      scope: nextScope
    })
  }

  const updatePrintScope = (scope: 'MINE' | 'ALL') => {
    setPrintScope(scope)
    setPrintPage(1)
    void refreshPrintList({ scope, page: 1 })
  }

  const updatePrintSearch = (value: string) => {
    printSearchRef.current = value
    setPrintSearch(value)
    setPrintPage(1)
    void refreshPrintList({ search: value, page: 1 })
  }

  const handlePrintSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return

    event.preventDefault()
    event.stopPropagation()
    keepPrintSearchFocused()
  }

  const keepPrintSearchFocused = () => {
    const focusSearch = () => printSearchInputRef.current?.focus({ preventScroll: true })

    focusSearch()
    window.setTimeout(focusSearch, 0)
    window.setTimeout(focusSearch, 80)
    window.setTimeout(focusSearch, 220)
  }

  const handlePrintSearchBlur = () => {
    if (performance.now() > scannerSuppressUntilRef.current) return

    keepPrintSearchFocused()
  }

  const updatePrintPageSize = (value: number) => {
    setPrintPageSize(value)
    setPrintPage(1)
    void refreshPrintList({ page: 1, pageSize: value })
  }

  const printIssuedMeal = async (item: ScanItem, printKind: 'LABELS' | 'JOURNAL') => {
    if (!item.issuedId) return

    const loadingKey = `${printKind}:${item.issuedId}`
    if (printLoadingKeysRef.current.has(loadingKey)) return

    printLoadingKeysRef.current.add(loadingKey)
    setPrintLoadingIds(prev => [...prev, loadingKey])
    setPrintMessage('')

    try {
      const res = await fetch('/api/vydaj-stravy/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issuedId: item.issuedId, printKind })
      })
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Výdaj sa nepodarilo odoslať do tlače.')
      }

      setPrintMessage(json.message || 'Výdaj bol odoslaný do tlače.')
      setPrintMessageType('success')
    } catch (err: any) {
      setPrintMessage(err?.message || 'Výdaj sa nepodarilo odoslať do tlače.')
      setPrintMessageType('error')
    } finally {
      printLoadingKeysRef.current.delete(loadingKey)
      setPrintLoadingIds(prev => prev.filter(key => key !== loadingKey))
    }
  }

  const setPrintStop = async (printerId: 'vydaj-1' | 'vydaj-zurnal', stop: boolean) => {
    const loadingKey = `${printerId}:${stop ? 'STOP' : 'START'}`

    setPrintControlLoading(loadingKey)
    setPrintMessage('')

    try {
      const res = await fetch('/api/vydaj-stravy/print-control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ printerId, stop })
      })
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Tlač sa nepodarilo ovládať.')
      }

      setPrintMessage(json.message || (stop ? 'Tlač bola zastavená.' : 'Tlač bola povolená.'))
      setPrintMessageType('success')
    } catch (err: any) {
      setPrintMessage(err?.message || 'Tlač sa nepodarilo ovládať.')
      setPrintMessageType('error')
    } finally {
      setPrintControlLoading('')
    }
  }

  const cancelPendingPrintJobs = async (printerId: 'vydaj-1' | 'vydaj-zurnal') => {
    const loadingKey = `${printerId}:CANCEL`

    setPrintControlLoading(loadingKey)
    setPrintMessage('')

    try {
      const res = await fetch('/api/vydaj-stravy/print-control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ printerId, stop: true, cancelPending: true })
      })
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Čakajúce tlačové úlohy sa nepodarilo zrušiť.')
      }

      setPrintMessage(json.message || 'Čakajúce tlačové úlohy boli zrušené.')
      setPrintMessageType('success')
    } catch (err: any) {
      setPrintMessage(err?.message || 'Čakajúce tlačové úlohy sa nepodarilo zrušiť.')
      setPrintMessageType('error')
    } finally {
      setPrintControlLoading('')
    }
  }

  const syncPendingOfflineEventsInBackground = () => {
    if (offlineSyncPromiseRef.current) return offlineSyncPromiseRef.current
    if (typeof navigator === 'undefined' || !navigator.onLine) return Promise.resolve(false)

    setOfflineSyncing(true)
    const syncPromise = Promise.resolve().then(async () => {
      try {
        const events = await listOfflinePendingEvents()
        if (events.length === 0) {
          setOfflineNotice('')
          return true
        }

        setOfflineNotice('Synchronizujem offline výdaje.')

        const { response, data } = await fetchJsonWithTimeout('/api/offline/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events })
        }, OFFLINE_REQUEST_TIMEOUT_MS * 10)

        if (!response.ok) {
          throw new Error(data?.error || 'Synchronizácia offline výdajov zlyhala.')
        }

        await applyOfflineSyncResults(data.results || [])
        const conflictCount = Number(data.conflictCount || 0)
        const retryCount = Number(data.retryCount || 0)
        setOfflineNotice(conflictCount > 0
          ? `Offline synchronizácia hotová, konflikty: ${conflictCount}.`
          : retryCount > 0
            ? `Synchronizácia čaká na opakovanie (${retryCount}). Offline dáta zatiaľ nemením.`
            : ''
        )
        refreshRecentIssuedInBackground()
        return retryCount === 0
      } catch {
        setOfflineNotice('Offline výdaje ostali uložené v zariadení. Synchronizácia sa zopakuje po pripojení.')
        return false
      } finally {
        if (offlineSyncPromiseRef.current === syncPromise) {
          offlineSyncPromiseRef.current = null
        }
        setOfflineSyncing(false)
      }
    })
    offlineSyncPromiseRef.current = syncPromise
    return syncPromise
  }

  const downloadOfflineSnapshotInBackground = async (mode: 'auto' | 'manual' = 'auto'): Promise<boolean> => {
    if (!canPrepareOfflineIssue) return false
    if (offlineSnapshotDownloadRef.current || busyRef.current || decisionOpenRef.current) return false
    if (typeof navigator === 'undefined' || !navigator.onLine) return false

    offlineSnapshotDownloadRef.current = true
    setOfflineSnapshotLoading(true)

    try {
      const pendingEvents = await listOfflinePendingEvents()
      if (pendingEvents.length > 0) {
        await syncPendingOfflineEventsInBackground()
        const remainingEvents = await listOfflinePendingEvents()
        if (remainingEvents.length > 0) {
          setOfflineNotice(`Offline dáta zatiaľ nemením: ${remainingEvents.length} výdajov čaká na synchronizáciu.`)
          return false
        }
      }

      const deviceId = await getOrCreateOfflineDeviceId()
      const currentDate = datumRef.current
      const currentMeal = typJedlaRef.current

      if (mode === 'auto') {
        const snapshots = await listOfflineSnapshots()
        const latestMatchingSnapshot = snapshots
          .filter(snapshot => snapshot.mealDate === currentDate && snapshot.mealType === currentMeal)
          .sort((a, b) => b.preparedAt.localeCompare(a.preparedAt))[0] || null

        if (latestMatchingSnapshot) {
          const deltaParams = new URLSearchParams({
            date: currentDate,
            meal: currentMeal,
            since: latestMatchingSnapshot.preparedAt,
            snapshotId: latestMatchingSnapshot.snapshotId
          })
          const { response: deltaResponse, data: deltaData } = await fetchJsonWithTimeout(`/api/offline/snapshot/delta?${deltaParams.toString()}`, {
            method: 'GET',
            cache: 'no-store'
          }, OFFLINE_REQUEST_TIMEOUT_MS * 6)

          if (deltaResponse.ok && deltaData?.ok && deltaData.mode === 'no_changes') {
            const time = new Intl.DateTimeFormat('sk-SK', {
              hour: '2-digit',
              minute: '2-digit'
            }).format(new Date())
            setOfflineNotice(`Offline záloha bez zmien ${time}.`)
            return true
          }

          if (deltaResponse.ok && deltaData?.ok && deltaData.mode === 'patch') {
            const applied = await applyOfflineSnapshotDelta({
              snapshotId: deltaData.snapshotId,
              preparedAt: deltaData.preparedAt,
              validUntil: deltaData.validUntil,
              affectedPersonIds: deltaData.affectedPersonIds || [],
              affectedIssueIds: deltaData.affectedIssueIds || [],
              entitlements: deltaData.entitlements || [],
              qrCodes: deltaData.qrCodes || [],
              pickupUsers: deltaData.pickupUsers || []
            })

            if (applied) {
              const time = new Intl.DateTimeFormat('sk-SK', {
                hour: '2-digit',
                minute: '2-digit'
              }).format(new Date())
              const changedCount = Number(deltaData.counts?.affectedPeople || 0)
              setOfflineNotice(changedCount > 0
                ? `Offline zmeny doplnené ${time} · ${changedCount} osôb.`
                : `Offline zmeny doplnené ${time}.`
              )
              return true
            }
          }
        }
      }

      const params = new URLSearchParams({
        date: currentDate,
        meal: currentMeal,
        issueLocation: 'Hlavné výdajné miesto',
        deviceId
      })
      const { response, data } = await fetchJsonWithTimeout(`/api/offline/snapshot?${params.toString()}`, {
        method: 'GET',
        cache: 'no-store'
      }, OFFLINE_REQUEST_TIMEOUT_MS * 6)

      if (!response.ok) {
        throw new Error(data?.error || 'Offline dáta sa nepodarilo obnoviť.')
      }

      await saveOfflineSnapshotPayload({
        snapshot: data.snapshot,
        entitlements: data.entitlements || [],
        qrCodes: data.qrCodes || [],
        pickupUsers: data.pickupUsers || []
      })

      const time = new Intl.DateTimeFormat('sk-SK', {
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date())
      setOfflineNotice(mode === 'manual'
        ? `Offline dáta obnovené ${time}.`
        : `Offline záloha aktuálna ${time}.`
      )
      return true
    } catch (err: any) {
      setOfflineNotice(err?.message || 'Offline dáta sa nepodarilo obnoviť.')
      return false
    } finally {
      offlineSnapshotDownloadRef.current = false
      setOfflineSnapshotLoading(false)
    }
  }

  useEffect(() => {
    if (typeof navigator === 'undefined') return

    const clearNetworkRecoveryTimer = () => {
      if (networkRecoveryTimerRef.current !== null) {
        window.clearTimeout(networkRecoveryTimerRef.current)
        networkRecoveryTimerRef.current = null
      }
    }

    const scheduleNetworkRecovery = (recoverNetwork: () => void) => {
      if (networkRecoveryTimerRef.current !== null) return
      const retryDelay = networkRecoveryDelayRef.current
      networkRecoveryDelayRef.current = Math.min(retryDelay * 2, NETWORK_RECOVERY_MAX_DELAY_MS)
      networkRecoveryTimerRef.current = window.setTimeout(() => {
        networkRecoveryTimerRef.current = null
        recoverNetwork()
      }, retryDelay)
    }

    const probeNetwork = () => {
      if (networkProbePromiseRef.current) return networkProbePromiseRef.current

      const probe = fetchJsonWithTimeout('/api/offline/health', {
        method: 'GET',
        cache: 'no-store'
      }, NETWORK_RECOVERY_TIMEOUT_MS)
        .then(({ response, data }) => response.ok && Boolean(data?.ok))
        .catch(() => false)
        .finally(() => {
          if (networkProbePromiseRef.current === probe) {
            networkProbePromiseRef.current = null
          }
        })

      networkProbePromiseRef.current = probe
      return probe
    }

    probeNetworkRef.current = probeNetwork

    const recoverNetwork = () => {
      if (networkRecoveryInFlightRef.current) return

      networkRecoveryInFlightRef.current = true

      void (async () => {
        try {
          if (!await probeNetwork()) throw new Error('Pripojenie nie je pripravené.')

          clearNetworkRecoveryTimer()
          networkRecoveryDelayRef.current = NETWORK_RECOVERY_INITIAL_DELAY_MS
          setOnline(true)
          setOfflineNotice('')
          const synced = await syncPendingOfflineEventsInBackground()
          if (synced) {
            const snapshotReady = await downloadOfflineSnapshotInBackground('auto')
            if (!snapshotReady) scheduleNetworkRecovery(recoverNetwork)
          } else {
            scheduleNetworkRecovery(recoverNetwork)
          }
        } catch {
          setOnline(false)
          setOfflineNotice('Internet zatiaľ neodpovedá. Výdaj používa uložené offline dáta.')
          scheduleNetworkRecovery(recoverNetwork)
        } finally {
          networkRecoveryInFlightRef.current = false
        }
      })
    }

    recoverNetworkRef.current = recoverNetwork

    const handleOnline = () => {
      clearNetworkRecoveryTimer()
      networkRecoveryDelayRef.current = NETWORK_RECOVERY_INITIAL_DELAY_MS
      setOnline(true)
      setOfflineNotice('')
      recoverNetwork()
    }
    const handleOffline = () => {
      clearNetworkRecoveryTimer()
      networkRecoveryDelayRef.current = NETWORK_RECOVERY_INITIAL_DELAY_MS
      setOnline(false)
      setOfflineNotice('Offline režim. Výdaj používa dáta uložené v tomto zariadení.')
      scheduleNetworkRecovery(recoverNetwork)
    }
    const handleResume = () => {
      if (document.visibilityState !== 'visible') return
      if (navigator.onLine) {
        setOnline(true)
        setOfflineNotice('')
      }
      recoverNetwork()
    }

    setOnline(navigator.onLine)
    if (navigator.onLine) {
      void syncPendingOfflineEventsInBackground()
    } else {
      scheduleNetworkRecovery(recoverNetwork)
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('focus', handleResume)
    window.addEventListener('pageshow', handleResume)
    document.addEventListener('visibilitychange', handleResume)

    return () => {
      clearNetworkRecoveryTimer()
      recoverNetworkRef.current = () => undefined
      probeNetworkRef.current = async () => false
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('focus', handleResume)
      window.removeEventListener('pageshow', handleResume)
      document.removeEventListener('visibilitychange', handleResume)
    }
  }, [])

  useEffect(() => {
    if (!canPrepareOfflineIssue || !online) return

    const timeoutId = window.setTimeout(() => {
      void downloadOfflineSnapshotInBackground('auto')
    }, 1200)

    return () => window.clearTimeout(timeoutId)
  }, [canPrepareOfflineIssue, datum, typJedla, online])

  useEffect(() => {
    if (!canPrepareOfflineIssue) return

    const intervalId = window.setInterval(() => {
      void downloadOfflineSnapshotInBackground('auto')
    }, 5 * 60 * 1000)

    return () => window.clearInterval(intervalId)
  }, [canPrepareOfflineIssue])

  const refreshStats = async () => {
    setStatsLoading(true)
    setStatsError('')

    try {
      const params = new URLSearchParams({ datum })
      const res = await fetch(`/api/vydaj-stravy/stats?${params.toString()}`)
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok || !json.stats) {
        setStatsError(json.error || 'Prehľad sa nepodarilo načítať.')
        return
      }

      setMealStats(json.stats)
    } catch {
      setStatsError('Prehľad sa nepodarilo načítať.')
    } finally {
      setStatsLoading(false)
    }
  }

  const openStats = () => {
    setStatsOpen(true)
    refreshStats()
  }

  const loadIssueReport = async (nextType = reportType) => {
    setReportLoading(true)
    setReportMessage('')

    try {
      const params = new URLSearchParams({
        datum: reportDate,
        typJedla: reportMeal,
        type: nextType
      })
      const res = await fetch(`/api/vydaj-stravy/reports?${params.toString()}`)
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok || !json.report) {
        setReportData(null)
        setReportMessage(json.error || 'Report sa nepodarilo načítať.')
        setReportMessageType('error')
        return
      }

      setReportData(json.report)
      setReportMessage('')
    } catch {
      setReportData(null)
      setReportMessage('Report sa nepodarilo načítať.')
      setReportMessageType('error')
    } finally {
      setReportLoading(false)
    }
  }

  const openReports = () => {
    setReportDate(datum)
    setReportMeal(typJedla)
    setReportType('UNISSUED')
    setReportData(null)
    setReportMessage('')
    setReportsOpen(true)
  }

  const selectReportType = (nextType: IssueReportType) => {
    setReportType(nextType)
    void loadIssueReport(nextType)
  }

  const printIssueReport = async () => {
    setReportPrinting(true)
    setReportMessage('')

    try {
      const res = await fetch('/api/vydaj-stravy/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          datum: reportDate,
          typJedla: reportMeal,
          type: reportType
        })
      })
      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok) {
        setReportMessage(json.error || 'Report sa nepodarilo odoslať do tlače.')
        setReportMessageType('error')
        return
      }

      if (json.report) setReportData(json.report)
      setReportMessage(json.message || 'Report bol odoslaný do tlače.')
      setReportMessageType('success')
    } catch {
      setReportMessage('Report sa nepodarilo odoslať do tlače.')
      setReportMessageType('error')
    } finally {
      setReportPrinting(false)
    }
  }

  useEffect(() => {
    setSelectedCancelIds([])
    if (fullMode) {
      refreshRecentIssued()
    } else {
      setRecentIssued([])
    }
  }, [datum, typJedla, fullMode])

  const issueFromOfflineSnapshot = async ({
    qrCode,
    issueAction,
    bulkIssueId,
    mealDate,
    mealType,
    networkUncertain = false
  }: {
    qrCode: string
    issueAction?: 'INDIVIDUAL' | 'BULK'
    bulkIssueId?: string
    mealDate: string
    mealType: Meal
    networkUncertain?: boolean
  }) => {
    let offlineResult = await processOfflineIssueQr({
      qrCode,
      issueAction,
      bulkIssueId,
      mealDate,
      mealType
    })

    const cannotVerifyOffline = networkUncertain && typeof navigator !== 'undefined' && navigator.onLine &&
      !offlineResult.ok && ['NO_OFFLINE_DATA', 'UNKNOWN_QR', 'NO_ENTITLEMENT'].includes(offlineResult.status)

    if (cannotVerifyOffline) {
      offlineResult = {
        ...offlineResult,
        status: 'SERVER_TIMEOUT',
        tone: 'warning',
        message: 'Online sken sa nepotvrdil. Skús ho zopakovať.'
      }
    }

    if (offlineResult.decision) {
      decisionOpenRef.current = true
      triggerScanFlash('warning')
      setIssueDecision({
        qrCode: offlineResult.decision.qrCode,
        personName: offlineResult.decision.personName,
        email: '',
        choice: offlineResult.decision.choice,
        individual: offlineResult.decision.individual,
        bulkIssues: offlineResult.decision.bulkIssues.map(issue => ({
          id: issue.id,
          groupId: '',
          groupName: issue.groupName,
          count: issue.count,
          summary: { ...issue.summary, NEZADANE: 0 },
          includesScannedPerson: issue.includesScannedPerson
        }))
      })
      setQrValue('')
      setOfflineNotice('Offline režim. Výdaj sa ukladá lokálne v zariadení.')
      return
    }

    const item = offlineResultToScanItem(offlineResult, mealType)
    addHistory(item)

    if (offlineResult.ok) {
      const issuedCount = Math.max(1, Number(offlineResult.issuedCount || 1))
      triggerScanFlash('success')
      playBeep('ok')
      setSuccessCount(prev => prev + issuedCount)
      setOfflineNotice('Offline výdaj uložený v zariadení. Po návrate internetu sa zosynchronizuje.')
    } else {
      if (offlineResult.status === 'SERVER_TIMEOUT') {
        triggerScanFlash('warning')
        setOfflineNotice('')
      } else {
        triggerScanFlash('error')
        playBeep('error')
        setErrorCount(prev => prev + 1)
        setOfflineNotice(offlineResult.status === 'NO_OFFLINE_DATA'
          ? 'Offline dáta pre výdaj nie sú pripravené. Najprv ich stiahni v Offline režime.'
          : 'Offline režim. Výdaj používa dáta uložené v tomto zariadení.'
        )
      }
    }

    setQrValue('')
  }

  const submitQr = async (
    manualValue?: string,
    issueAction?: 'INDIVIDUAL' | 'BULK',
    bulkIssueId?: string
  ) => {
    const cleanQr = String(manualValue ?? qrValue).trim()
    if (!cleanQr || busyRef.current || (decisionOpenRef.current && !issueAction)) return

    const currentDatum = datumRef.current
    const currentTypJedla = typJedlaRef.current

    busyRef.current = true
    setLoading(true)
    let onlineScanAttempted = false
    let onlineResponseReceived = false
    let offlineFallbackAttempted = false

    try {
      const shouldUseOffline = typeof navigator !== 'undefined' && !navigator.onLine
      const networkUncertain = false

      if (shouldUseOffline) {
        offlineFallbackAttempted = true
        await issueFromOfflineSnapshot({
          qrCode: cleanQr,
          issueAction,
          bulkIssueId,
          mealDate: currentDatum,
          mealType: currentTypJedla,
          networkUncertain
        })
        return
      }

      const requestOnlineScan = async () => {
        onlineScanAttempted = true
        const result = await fetchJsonWithTimeout('/api/vydaj-stravy/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qrCode: cleanQr,
            datum: currentDatum,
            typJedla: currentTypJedla,
            issueAction,
            bulkIssueId
          })
        }, ONLINE_SCAN_TIMEOUT_MS)

        return result
      }

      let onlineResult: Awaited<ReturnType<typeof requestOnlineScan>> | null = null

      try {
        onlineResult = await requestOnlineScan()
        onlineResponseReceived = true
      } catch {
        const networkUncertain = typeof navigator !== 'undefined' && navigator.onLine
        if (networkUncertain) {
          recoverNetworkRef.current()
        }

        offlineFallbackAttempted = true
        await issueFromOfflineSnapshot({
          qrCode: cleanQr,
          issueAction,
          bulkIssueId,
          mealDate: currentDatum,
          mealType: currentTypJedla,
          networkUncertain
        })
        return
      }

      if (!onlineResult) throw new Error('Sken sa nepodarilo overiť online ani offline.')
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        setOnline(true)
        setOfflineNotice('')
      }
      const { response: res, data: json } = onlineResult

      if (json.status === 'ISSUE_DECISION_REQUIRED') {
        decisionOpenRef.current = true
        triggerScanFlash('warning')
        setIssueDecision({
          qrCode: cleanQr,
          personName: String(json.person?.fullName || ''),
          email: String(json.person?.email || ''),
          choice: String(json.choice || ''),
          individual: {
            available: Boolean(json.individual?.available),
            alreadyIssued: Boolean(json.individual?.alreadyIssued),
            hasEntitlement: Boolean(json.individual?.hasEntitlement)
          },
          bulkIssues: (json.bulkIssues || []).map((issue: any) => ({
            id: String(issue.id || ''),
            groupId: String(issue.groupId || ''),
            groupName: String(issue.groupName || ''),
            count: Number(issue.count || 0),
            summary: issue.summary || {
              MASO: 0,
              VEGE: 0,
              DIETA: 0,
              NEZADANE: 0
            },
            includesScannedPerson: Boolean(issue.includesScannedPerson)
          }))
        })
        setQrValue('')
        return
      }

      const ok = !!json.ok && res.ok
      const tone = toneOf(String(json.status || ''), ok)
      const item: ScanItem = {
        id: makeScanId(),
        typJedla: currentTypJedla,
        status: String(json.status || (ok ? 'ISSUED' : 'ERROR')),
        tone,
        message: String(json.message || json.error || 'Nepodarilo sa spracovať QR.'),
        personName: String(json.person?.fullName || ''),
        email: String(json.person?.email || ''),
        choice: String(json.choice || ''),
        method: String(json.method || ''),
        groupName: String(json.groupName || ''),
        issuedId: String(json.issuedId || ''),
        issuedAt: String(json.issuedAt || new Date().toISOString()),
        summary: json.bulkSummary || undefined
      }

      if (ok) {
        await recordServerIssuedInOfflineSnapshot({
          qrCode: cleanQr,
          mealDate: currentDatum,
          mealType: currentTypJedla,
          issueAction,
          bulkIssueId,
          issuedId: item.issuedId,
          issuedAt: item.issuedAt
        }).catch(() => {
          // Lokálna offline databáza je iba záloha; online výdaj nesmie zlyhať.
        })
      }

      addHistory(item)

      if (ok) {
        const issuedCount = Math.max(1, Number(json.issuedCount || 1))
        triggerScanFlash('success')
        playBeep('ok')
        setSuccessCount(prev => prev + issuedCount)
        if (item.issuedId) {
          setSelectedCancelIds([item.issuedId])
        }
        refreshRecentIssuedInBackground()
      } else {
        triggerScanFlash('error')
        playBeep('error')
        setErrorCount(prev => prev + 1)
      }

      setQrValue('')
    } catch (err: any) {
      if (offlineFallbackAttempted) {
        triggerScanFlash('error')
        playBeep('error')
        setErrorCount(prev => prev + 1)
        addHistory({
          id: `${Date.now()}-offline-error`,
          typJedla: currentTypJedla,
          status: 'ERROR',
          tone: 'error',
          message: err?.message || 'Offline výdaj sa nepodarilo uložiť.',
          personName: '',
          email: '',
          choice: '',
          method: '',
          groupName: '',
          issuedId: '',
          issuedAt: new Date().toISOString()
        })
      } else if (onlineScanAttempted && !onlineResponseReceived && typeof navigator !== 'undefined' && navigator.onLine) {
        recoverNetworkRef.current()

        await issueFromOfflineSnapshot({
          qrCode: cleanQr,
          issueAction,
          bulkIssueId,
          mealDate: currentDatum,
          mealType: currentTypJedla,
          networkUncertain: true
        })
      } else if (onlineScanAttempted && !onlineResponseReceived) {
        await issueFromOfflineSnapshot({
          qrCode: cleanQr,
          issueAction,
          bulkIssueId,
          mealDate: currentDatum,
          mealType: currentTypJedla,
          networkUncertain: false
        })
      } else {
        triggerScanFlash('error')
        playBeep('error')
        setErrorCount(prev => prev + 1)
        addHistory({
          id: `${Date.now()}-error`,
          typJedla: currentTypJedla,
          status: 'ERROR',
          tone: 'error',
          message: err?.message || 'Chyba pri offline výdaji.',
          personName: '',
          email: '',
          choice: '',
          method: '',
          groupName: '',
          issuedId: '',
          issuedAt: new Date().toISOString()
        })
      }
    } finally {
      busyRef.current = false
      setLoading(false)
      if (!decisionOpenRef.current) {
        focusQrInputIfSafe()
      }
    }
  }

  const closeIssueDecision = () => {
    if (loading) return

    decisionOpenRef.current = false
    setIssueDecision(null)
    focusQrInputIfSafe()
  }

  const confirmIssueDecision = async (
    issueAction: 'INDIVIDUAL' | 'BULK',
    bulkIssueId?: string
  ) => {
    if (!issueDecision || loading) return

    const qrCode = issueDecision.qrCode
    decisionOpenRef.current = false
    setIssueDecision(null)
    await submitQr(qrCode, issueAction, bulkIssueId)
  }

  const toggleCancelSelection = (issuedId: string) => {
    setSelectedCancelIds(prev => {
      if (prev.includes(issuedId)) {
        return prev.filter(id => id !== issuedId)
      }

      return [...prev, issuedId]
    })
  }

  const toggleBulkCancelSelection = (item: ScanItem) => {
    setSelectedCancelIds(prev => {
      const childIds = (item.children || []).map(child => child.issuedId)

      if (prev.includes(item.issuedId)) {
        return prev.filter(id => id !== item.issuedId)
      }

      return [...prev.filter(id => !childIds.includes(id)), item.issuedId]
    })
  }

  const toggleBulkChildCancelSelection = (parent: ScanItem, child: ScanItem) => {
    setSelectedCancelIds(prev => {
      const withoutParent = prev.filter(id => id !== parent.issuedId)

      if (withoutParent.includes(child.issuedId)) {
        return withoutParent.filter(id => id !== child.issuedId)
      }

      return [...withoutParent, child.issuedId]
    })
  }

  const saveChoiceChanges = async () => {
    const changedItems = editableIssuedItems.filter(item => {
      const nextChoice = editChoices[item.issuedId]
      return nextChoice && nextChoice !== item.choice
    })

    if (!changedItems.length || editLoading) return

    setEditLoading(true)

    try {
      for (const item of changedItems) {
        const res = await fetch('/api/vydaj-stravy/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            issuedId: item.issuedId,
            choice: editChoices[item.issuedId]
          })
        })

        const json = await res.json().catch(() => ({}))

        if (!res.ok || !json.ok) {
          throw new Error(json.error || `Úprava sa nepodarila pre ${item.personName || item.email || 'osobu'}.`)
        }
      }

      playBeep('ok')
      addHistory({
        id: `${Date.now()}-edit`,
        typJedla,
        status: 'UPDATED',
        tone: 'success',
        message: changedItems.length === 1
          ? 'Upravený výdaj'
          : `Upravené výdaje · ${personCountLabel(changedItems.length)}`,
        personName: '',
        email: '',
        choice: '',
        method: '',
        groupName: '',
        issuedId: '',
        issuedAt: new Date().toISOString(),
        detail: changedIssueDetail(changedItems, editChoices)
      })
      await refreshRecentIssued()
    } catch (err: any) {
      playBeep('error')
      addHistory({
        id: `${Date.now()}-edit-error`,
        typJedla,
        status: 'UPDATE_ERROR',
        tone: 'error',
        message: err?.message || 'Úprava sa nepodarila.',
        personName: '',
        email: '',
        choice: '',
        method: '',
        groupName: '',
        issuedId: '',
        issuedAt: new Date().toISOString()
      })
    } finally {
      setEditLoading(false)
      focusQrInputIfSafe()
    }
  }

  const cancelSelectedIssued = async () => {
    if (!selectedCancelItems.length || cancelLoading) return

    setCancelLoading(true)

    const cancelledIds: string[] = []

    try {
      const itemsToCancel = selectedCancelItems.flatMap(item => item.children?.length ? item.children : [item])
      const personIds = Array.from(new Set(itemsToCancel.map(item => item.personId).filter(Boolean))) as string[]

      if (!online || !navigator.onLine) {
        if (personIds.length !== itemsToCancel.length) {
          throw new Error('Lokálna záloha neobsahuje všetky vybrané osoby. Obnov zoznam po pripojení.')
        }

        const queued = await queueOfflineIssuedCancellation(personIds, datumRef.current, typJedlaRef.current)
        if (!queued.ok) {
          throw new Error('Vybrané výdaje sa v offline zálohe zmenili. Obnov zoznam a skús to znova.')
        }

        addHistory({
          id: `${Date.now()}-offline-server-cancel`,
          typJedla: typJedlaRef.current,
          status: 'CANCEL_QUEUED',
          tone: 'warning',
          message: `Storno ${queued.count} výdajov čaká na synchronizáciu.`,
          personName: queued.count === 1 ? itemsToCancel[0]?.personName || '' : `${queued.count} osôb`,
          email: '',
          choice: '',
          method: '',
          groupName: '',
          issuedId: '',
          issuedAt: new Date().toISOString()
        })
        setOfflineNotice(`Storno ${queued.count} výdajov je uložené v zariadení a čaká na synchronizáciu.`)
        playBeep('ok')
        setSelectedCancelIds([])
        await refreshRecentIssued()
        return
      }

      const idsToCancel = itemsToCancel.map(item => item.issuedId).filter(Boolean)

      if (!idsToCancel.length) return

      const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
      if (idsToCancel.some(id => !isUuid(id))) {
        setSelectedCancelIds([])
        setOfflineNotice('Obnovujem zoznam výdajov zo servera. Vyber ich znova.')
        await refreshRecentIssued()
        return
      }

      const res = await fetch('/api/vydaj-stravy/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issuedIds: idsToCancel })
      })

      const json = await res.json().catch(() => ({}))

      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Storno sa nepodarilo.')
      }

      if (Array.isArray(json.offlineCacheChanges)) {
        try {
          await recordServerCancelledInOfflineSnapshot(json.offlineCacheChanges as OfflineServerCancellation[])
        } catch {
          setOfflineNotice('Storno je uložené. Offline zálohu sa nepodarilo aktualizovať, obnovujem ju zo servera.')
          void downloadOfflineSnapshotInBackground('auto')
        }
      } else {
        setOfflineNotice('Storno je uložené. Offline zálohu obnovujem zo servera.')
        void downloadOfflineSnapshotInBackground('auto')
      }

      cancelledIds.push(...idsToCancel)

      selectedCancelItems.forEach(item => {
        const count = item.children?.length || 1
        addHistory({
          ...item,
          id: `${Date.now()}-cancel-${item.issuedId}`,
          status: 'CANCELLED',
          tone: 'warning',
          personName: item.itemType === 'BULK'
            ? item.groupName || item.personName || 'Hromadný výdaj'
            : item.personName,
          email: '',
          message: item.itemType === 'BULK'
            ? `Hromadný výdaj bol stornovaný (${count} osôb).`
            : 'Výdaj bol stornovaný.'
        })
      })

      playBeep('ok')
      await refreshRecentIssued()
      setSelectedCancelIds([])
    } catch (err: any) {
      playBeep('error')
      addHistory({
        id: `${Date.now()}-cancel-error`,
        typJedla,
        status: 'CANCEL_ERROR',
        tone: 'error',
        message: err?.message || 'Storno sa nepodarilo.',
        personName: '',
        email: '',
        choice: '',
        method: '',
        groupName: '',
        issuedId: '',
        issuedAt: new Date().toISOString()
      })
      if (cancelledIds.length > 0) {
        await refreshRecentIssued()
      }
    } finally {
      setCancelLoading(false)
      focusQrInputIfSafe()
    }
  }

  useEffect(() => {
    submitQrRef.current = submitQr
    refreshPrintListRef.current = refreshPrintList
  })

  useEffect(() => {
    const resetScannerBuffer = () => {
      scannerKeyBufferRef.current = { value: '', firstAt: 0, lastAt: 0, printSearchBefore: null }
    }

    const restorePrintSearchAfterScan = (target: EventTarget | null, scanText: string, searchBefore: string | null) => {
      if (target !== printSearchInputRef.current) return

      const fallbackSearch = printSearchInputRef.current?.value.endsWith(scanText)
        ? printSearchInputRef.current.value.slice(0, -scanText.length)
        : printSearchRef.current
      const restoredSearch = searchBefore ?? fallbackSearch

      printSearchRef.current = restoredSearch
      setPrintSearch(restoredSearch)
      setPrintPage(1)
      void refreshPrintListRef.current?.({ search: restoredSearch, page: 1 })
      keepPrintSearchFocused()
    }

    const handleScannerKey = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return

      const now = performance.now()
      const buffer = scannerKeyBufferRef.current
      const isPrintSearchTarget = event.target === printSearchInputRef.current

      if (
        isPrintSearchTarget &&
        now < scannerSuppressUntilRef.current &&
        event.key !== 'Enter' &&
        event.key.length !== 1
      ) {
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (event.key.length === 1) {
        if (
          isPrintSearchTarget &&
          (
            now < scannerSuppressUntilRef.current ||
            (buffer.value.length >= 3 && now - buffer.lastAt < 45)
          )
        ) {
          scannerSuppressUntilRef.current = now + 900
          event.preventDefault()
          event.stopPropagation()
        }

        if (!buffer.value || now - buffer.lastAt > 80) {
          scannerKeyBufferRef.current = {
            value: event.key,
            firstAt: now,
            lastAt: now,
            printSearchBefore: isPrintSearchTarget ? printSearchRef.current : null
          }
          return
        }

        scannerKeyBufferRef.current = {
          value: (buffer.value + event.key).slice(-160),
          firstAt: buffer.firstAt,
          lastAt: now,
          printSearchBefore: buffer.printSearchBefore
        }
        return
      }

      if (event.key !== 'Enter') {
        if (now - buffer.lastAt > 120) resetScannerBuffer()
        return
      }

      const scanText = buffer.value.trim()
      const duration = Math.max(1, buffer.lastAt - buffer.firstAt)
      const avgGap = scanText.length > 1 ? duration / (scanText.length - 1) : duration
      const looksLikeQrInput = /^[A-Za-z0-9_-]{6,160}$/.test(scanText)
      const isLikelyScanner =
        scanText.length >= 6 &&
        now - buffer.lastAt < 160 &&
        (duration < 700 || avgGap < 35)

      resetScannerBuffer()

      if (isPrintSearchTarget && (!isLikelyScanner || !looksLikeQrInput)) {
        event.preventDefault()
        event.stopPropagation()
        keepPrintSearchFocused()
        return
      }

      if (!isLikelyScanner) return

      scannerSuppressUntilRef.current = now + 900
      event.preventDefault()
      event.stopPropagation()

      restorePrintSearchAfterScan(event.target, scanText, buffer.printSearchBefore)
      setQrValue('')
      void submitQrRef.current?.(scanText)
    }

    const handleScannerKeyUp = (event: globalThis.KeyboardEvent) => {
      if (
        event.target === printSearchInputRef.current &&
        performance.now() < scannerSuppressUntilRef.current
      ) {
        event.preventDefault()
        event.stopPropagation()
        keepPrintSearchFocused()
      }
    }

    window.addEventListener('keydown', handleScannerKey, true)
    window.addEventListener('keypress', handleScannerKeyUp, true)
    window.addEventListener('keyup', handleScannerKeyUp, true)
    return () => {
      window.removeEventListener('keydown', handleScannerKey, true)
      window.removeEventListener('keypress', handleScannerKeyUp, true)
      window.removeEventListener('keyup', handleScannerKeyUp, true)
    }
  }, [])

  const cancelLastOfflineIssued = async () => {
    if (cancelLoading) return

    setCancelLoading(true)

    try {
      const result = await cancelLastOfflineIssue()
      const item = offlineResultToScanItem(result, typJedlaRef.current)
      addHistory(item)

      if (result.ok) {
        playBeep('ok')
        setOfflineNotice('Offline storno uložené v zariadení. Po návrate internetu sa zosynchronizuje.')
      } else {
        playBeep('error')
        setOfflineNotice(result.message || 'Offline storno sa nepodarilo.')
      }
    } catch (err: any) {
      playBeep('error')
      addHistory({
        id: `${Date.now()}-offline-cancel-error`,
        typJedla: typJedlaRef.current,
        status: 'CANCEL_ERROR',
        tone: 'error',
        message: err?.message || 'Offline storno sa nepodarilo.',
        personName: '',
        email: '',
        choice: '',
        method: '',
        groupName: '',
        issuedId: '',
        issuedAt: new Date().toISOString()
      })
    } finally {
      setCancelLoading(false)
      focusQrInputIfSafe()
    }
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    submitQr()
  }

  return (
    <main style={{ ...styles.page, ...(isMobile ? styles.pageMobile : {}) }}>
      <header style={{ ...styles.header, ...(isMobile ? styles.headerMobile : {}) }}>
        <div style={isMobile ? styles.mobileHeaderText : undefined}>
          <div style={styles.kicker}>POHODA 2026</div>
          <h1 style={{ ...styles.title, ...(isMobile ? styles.titleMobile : {}) }}>Výdaj stravy</h1>
          <div style={{ ...styles.actor, ...(isMobile ? styles.actorMobile : {}) }}>{actorName}</div>
        </div>

        {!isMobile && <Link href="/dashboard" style={styles.backButton}>Späť</Link>}
      </header>

      {!isMobile && (
        <section style={styles.toolbar}>
          <label style={styles.field}>
            <span>Dátum</span>
            <input
              type="date"
              value={datum}
              onChange={event => updateDatum(event.target.value)}
              style={styles.dateInput}
            />
          </label>

          <div style={styles.mealSwitch}>
            {(['OBED', 'VECERA'] as Meal[]).map(meal => (
              <button
                key={meal}
                type="button"
                onClick={() => updateTypJedla(meal)}
                style={{
                  ...styles.mealButton,
                  ...(typJedla === meal ? styles.mealButtonActive : {})
                }}
              >
                {mealLabel(meal)}
              </button>
            ))}
          </div>
        </section>
      )}

      <section style={{ ...styles.scanGrid, ...(isMobile ? styles.scanGridMobile : {}) }}>
        <div style={{ ...styles.scanPanel, ...(isMobile ? styles.scanPanelMobile : {}) }}>
          <div style={{ ...styles.scanTop, ...(isMobile ? styles.scanTopMobile : {}) }}>
            <div>
              <div style={styles.scanLabel}>Aktuálny výdaj</div>
              <h2 style={{ ...styles.scanMeal, ...(isMobile ? styles.scanMealMobile : {}) }}>
                {formatIssueDate(datum)} · {mealLabel(typJedla)}
              </h2>
            </div>

            <div style={{ ...styles.liveBadge, ...(isMobile ? styles.liveBadgeMobile : {}) }}>
              {loading ? 'Spracúvam' : offlineSnapshotLoading ? 'Offline záloha' : online ? 'Pripravené' : 'Offline'}
            </div>
          </div>

          {showManualQrControls && (
            <>
              <input
                ref={inputRef}
                type="password"
                value={qrValue}
                onChange={event => setQrValue(event.target.value)}
                onKeyDown={onInputKeyDown}
                placeholder="Načítaj QR"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-label="QR kód"
                style={{ ...styles.qrInput, ...(isMobile ? styles.qrInputMobile : {}) }}
                disabled={loading || Boolean(issueDecision)}
              />

              <button
                type="button"
                onClick={() => submitQr()}
                disabled={loading || Boolean(issueDecision) || !qrValue.trim()}
                style={{
                  ...styles.primaryButton,
                  ...(isMobile ? styles.primaryButtonMobile : {}),
                  opacity: loading || issueDecision || !qrValue.trim() ? 0.55 : 1
                }}
              >
                {loading ? 'Kontrolujem...' : 'Vydať stravu'}
              </button>
            </>
          )}

          <div style={{ ...styles.cameraActions, ...(isMobile ? styles.cameraActionsMobile : {}) }}>
            {(!isMobile || !cameraOpen) && (
              <button
                type="button"
                onClick={() => setCameraOpen(prev => !prev)}
                style={{ ...styles.secondaryButton, ...(isMobile ? styles.cameraToggleMobile : {}) }}
              >
                {cameraOpen ? 'Vypnúť kameru' : 'Zapnúť kameru'}
              </button>
            )}

            <span style={{ ...styles.cameraStatus, ...(isMobile ? styles.cameraStatusMobile : {}) }}>
              {cameraReady ? '● ' : ''}
              {cameraStatus}
            </span>
          </div>

          {offlineNotice && (
            <div style={styles.offlineNotice}>{offlineNotice}</div>
          )}

          {cameraOpen && (
            <div style={{ ...styles.cameraBox, ...(isMobile ? styles.cameraBoxMobile : {}) }}>
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                style={styles.cameraVideo}
              />
              <canvas ref={canvasRef} style={styles.hiddenCanvas} />

              <div
                style={{
                  ...styles.cameraFrame,
                  borderColor: scanFlash ? scanFlashColor(scanFlash) : cameraReady ? '#22c55e' : '#f97316',
                  boxShadow: scanFlash
                    ? `0 0 0 999px ${scanFlashColor(scanFlash)}55, 0 0 26px ${scanFlashColor(scanFlash)}`
                    : styles.cameraFrame.boxShadow
                }}
              />

              {scanFlash && (
                <div
                  style={{
                    ...styles.scanFlashOverlay,
                    background: `${scanFlashColor(scanFlash)}d9`
                  }}
                >
                  {scanFlashLabel(scanFlash)}
                </div>
              )}

              {!cameraReady && (
                <div style={styles.cameraOverlay}>
                  {cameraStatus}
                </div>
              )}

              <button
                type="button"
                style={{
                  ...styles.torchButton,
                  opacity: cameraReady && torchAvailable && !torchChanging ? 1 : 0.55,
                  background: torchOn ? '#facc15' : '#111827',
                  color: torchOn ? '#111827' : '#fff'
                }}
                onClick={() => setCameraTorch(!torchOn)}
                disabled={!cameraReady || !torchAvailable || torchChanging}
              >
                {torchChanging ? '...' : torchOn ? 'Svetlo zap.' : 'Svetlo'}
              </button>
            </div>
          )}
        </div>

        <aside style={{
          ...styles.resultPanel,
          ...(isMobile ? styles.resultPanelMobile : {}),
          ...(lastItem ? styles[`tone_${lastItem.tone}`] : {})
        }}>
          {!lastItem ? (
            <>
              <div style={{ ...styles.resultEmpty, ...(isMobile ? styles.resultEmptyMobile : {}) }}>Čaká sa na prvý QR kód.</div>
              <div style={{ ...styles.resultHint, ...(isMobile ? styles.resultHintMobile : {}) }}>Systém najprv overí blokovanie, nárok, duplicitu výdaja a prípadnú hromadnú prípravu.</div>
            </>
          ) : (
            <>
              <div style={{ ...styles.resultStatus, ...(isMobile ? styles.resultStatusMobile : {}) }}>{lastItem.message}</div>
              <div style={{ ...styles.resultName, ...(isMobile ? styles.resultNameMobile : {}) }}>{lastItem.personName || 'Bez mena'}</div>
              {lastItem.email && <div style={styles.resultSub}>{lastItem.email}</div>}

              <div style={styles.badges}>
                {lastItem.choice && <span style={styles.badge}>{choiceLabel(lastItem.choice)}</span>}
                {lastItem.method && <span style={styles.badge}>{methodLabel(lastItem.method)}</span>}
                {lastItem.groupName && <span style={styles.badge}>{lastItem.groupName}</span>}
              </div>

              {lastItem.issuedAt && (
                <div style={styles.resultTime}>{formatTime(lastItem.issuedAt)}</div>
              )}
            </>
          )}
        </aside>
      </section>

      <section style={{
        ...styles.statsGrid,
        ...(fullMode ? styles.statsGridWithPrint : {}),
        ...(isMobile ? styles.statsGridMobile : {})
      }}>
        <div style={styles.statBoxGreen}>
          <span>Vydané teraz</span>
          <b>{successCount}</b>
        </div>
        <div style={styles.statBoxRed}>
          <span>Kontroly stop</span>
          <b>{errorCount}</b>
        </div>
        {fullMode && (
          <button type="button" onClick={openPrintModal} style={styles.printButton}>
            Tlač výdaja
          </button>
        )}
        {fullMode && (
          <button type="button" onClick={openReports} style={styles.reportsButton}>
            Reporty výdaja
          </button>
        )}
        <button type="button" onClick={openStats} style={styles.statsButton}>
          Prehľad stravy
        </button>
      </section>

      {printOpen && (
        <>
          <div
            style={{
              ...styles.printScanRibbon,
              ...styles.printScanRibbonOverlay,
              background: issueDecision ? '#16a34a' : lastItem ? scanRibbonColor(lastItem.tone) : '#334155',
              borderColor: issueDecision ? '#16a34a' : lastItem ? scanRibbonColor(lastItem.tone) : '#334155'
            }}
          >
            <b>{issueDecision ? 'HROMADNÝ' : lastItem ? scanRibbonLabel(lastItem) : 'SKENER PRIPRAVENÝ'}</b>
            <span style={styles.printScanStatusText}>
              {issueDecision ? decisionRibbonDetail(issueDecision) : lastItem ? scanRibbonDetail(lastItem) : 'Čaká na QR kód'}
            </span>
          </div>
          <div style={{ ...styles.modalBackdrop, ...styles.printBackdrop }} onClick={() => setPrintOpen(false)}>
          <div style={styles.printModal} onClick={event => event.stopPropagation()}>
            <div style={styles.statsModalHeader}>
              <div>
                <h2 style={styles.sectionTitle}>Tlač výdaja</h2>
              </div>
              <button type="button" onClick={() => setPrintOpen(false)} style={styles.closeButton}>
                Zavrieť
              </button>
            </div>

            {printMessage && (
              <div style={printMessageType === 'success' ? styles.printMessageOk : styles.printMessageError}>
                {printMessage}
              </div>
            )}

            <div style={{ ...styles.printControlBox, ...(isMobile ? styles.printControlBoxMobile : {}) }}>
              <div style={styles.printControlGroup}>
                <span style={styles.printControlLabel}>Etikety</span>
                <div style={styles.printControlButtons}>
                  <button
                    type="button"
                    onClick={() => void setPrintStop('vydaj-1', true)}
                    disabled={!!printControlLoading}
                    style={styles.printStopButton}
                  >
                    {printControlLoading === 'vydaj-1:STOP' ? 'Stop...' : 'Stop'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void setPrintStop('vydaj-1', false)}
                    disabled={!!printControlLoading}
                    style={styles.printResumeButton}
                  >
                    {printControlLoading === 'vydaj-1:START' ? 'Povoľujem...' : 'Povoliť'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelPendingPrintJobs('vydaj-1')}
                    disabled={!!printControlLoading}
                    style={styles.printCancelButton}
                  >
                    {printControlLoading === 'vydaj-1:CANCEL' ? 'Ruším...' : 'Zrušiť'}
                  </button>
                </div>
              </div>
              <div style={styles.printControlGroup}>
                <span style={styles.printControlLabel}>Žurnál</span>
                <div style={styles.printControlButtons}>
                  <button
                    type="button"
                    onClick={() => void setPrintStop('vydaj-zurnal', true)}
                    disabled={!!printControlLoading}
                    style={styles.printStopButton}
                  >
                    {printControlLoading === 'vydaj-zurnal:STOP' ? 'Stop...' : 'Stop'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void setPrintStop('vydaj-zurnal', false)}
                    disabled={!!printControlLoading}
                    style={styles.printResumeButton}
                  >
                    {printControlLoading === 'vydaj-zurnal:START' ? 'Povoľujem...' : 'Povoliť'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelPendingPrintJobs('vydaj-zurnal')}
                    disabled={!!printControlLoading}
                    style={styles.printCancelButton}
                  >
                    {printControlLoading === 'vydaj-zurnal:CANCEL' ? 'Ruším...' : 'Zrušiť'}
                  </button>
                </div>
              </div>
            </div>

            {fullMode && (
              <div style={styles.printScopeTabs}>
                <button
                  type="button"
                  onClick={() => updatePrintScope('MINE')}
                  style={{
                    ...styles.printScopeTab,
                    ...(printScope === 'MINE' ? styles.printScopeTabActive : {})
                  }}
                >
                  Moje
                </button>
                <button
                  type="button"
                  onClick={() => updatePrintScope('ALL')}
                  style={{
                    ...styles.printScopeTab,
                    ...(printScope === 'ALL' ? styles.printScopeTabActive : {})
                  }}
                >
                  Všetky
                </button>
              </div>
            )}

            <div style={styles.printSearchRow}>
              <input
                ref={printSearchInputRef}
                type="text"
                inputMode="search"
                value={printSearch}
                onChange={event => updatePrintSearch(event.target.value)}
                onKeyDown={handlePrintSearchKeyDown}
                onBlur={handlePrintSearchBlur}
                placeholder="Hľadať osobu alebo skupinu"
                style={styles.printSearchInput}
              />
              <select
                value={printPageSize}
                onChange={event => updatePrintPageSize(Number(event.target.value))}
                style={styles.printPageSizeSelect}
              >
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
            <div style={styles.printListMeta}>
              {printSearch.trim()
                ? `Hľadanie vo všetkých vydajoch · nájdené ${printTotal}`
                : `${printScope === 'ALL' && fullMode ? 'Všetky vydaje' : 'Moje vydaje'} · nájdené ${printTotal}`}
              {printListLoading ? ' · načítavam' : ''}
            </div>

            <div style={styles.printScrollArea}>
              {recentIssued.length === 0 ? (
                <div style={styles.emptyHistory}>Zatiaľ nie je čo tlačiť.</div>
              ) : (
                <div style={styles.printList}>
                  {recentIssued.map(item => (
                    <div key={item.issuedId} style={styles.printItem}>
                      <div style={styles.printItemText}>
                        <b>{item.itemType === 'BULK' ? (item.groupName || item.personName || 'Skupinový výdaj') : (item.personName || item.email || '-')}</b>
                        <span>
                          {mealLabel(item.typJedla)} · {formatTime(item.issuedAt)} · {methodLabel(item.method)}
                          {item.itemType === 'BULK' && item.children?.length ? ` · ${item.children.length} osôb` : ''}
                        </span>
                        {item.itemType === 'BULK' && item.summary && (
                          <em>{choiceSummaryLabel(item.summary)}</em>
                        )}
                        {item.itemType !== 'BULK' && item.choice && (
                          <em>{choiceLabel(item.choice)}</em>
                        )}
                      </div>
                      <div style={styles.printItemActions}>
                        <button
                          type="button"
                          onClick={() => printIssuedMeal(item, 'LABELS')}
                          disabled={printLoadingIds.includes(`LABELS:${item.issuedId}`)}
                          style={{
                            ...styles.printItemButton,
                            opacity: printLoadingIds.includes(`LABELS:${item.issuedId}`) ? 0.65 : 1
                          }}
                        >
                          Etikety
                        </button>
                        <button
                          type="button"
                          onClick={() => printIssuedMeal(item, 'JOURNAL')}
                          disabled={printLoadingIds.includes(`JOURNAL:${item.issuedId}`)}
                          style={{
                            ...styles.printItemJournalButton,
                            opacity: printLoadingIds.includes(`JOURNAL:${item.issuedId}`) ? 0.65 : 1
                          }}
                        >
                          Žurnál
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={styles.printPager}>
              <button
                type="button"
                onClick={() => {
                  const nextPage = Math.max(1, printPage - 1)
                  setPrintPage(nextPage)
                  void refreshPrintList({ page: nextPage })
                }}
                disabled={printPage <= 1}
                style={styles.printPagerButton}
              >
                Späť
              </button>
              <span style={styles.printListMeta}>Strana {printPage} / {printPageCount}</span>
              <button
                type="button"
                onClick={() => {
                  const nextPage = Math.min(printPageCount, printPage + 1)
                  setPrintPage(nextPage)
                  void refreshPrintList({ page: nextPage })
                }}
                disabled={printPage >= printPageCount}
                style={styles.printPagerButton}
              >
                Ďalej
              </button>
              <button type="button" onClick={() => void refreshPrintList()} style={styles.printPagerButton}>
                Obnoviť
              </button>
            </div>
          </div>
        </div>
        </>
      )}

      {reportsOpen && (
        <div style={styles.modalBackdrop} onClick={() => setReportsOpen(false)}>
          <div style={styles.reportModal} onClick={event => event.stopPropagation()}>
            <div style={styles.statsModalHeader}>
              <div>
                <h2 style={styles.sectionTitle}>Reporty výdaja</h2>
                <p style={styles.cancelHint}>Vyber deň, jedlo a typ reportu. Náhľad môžeš následne vytlačiť na pásku.</p>
              </div>
              <button type="button" onClick={() => setReportsOpen(false)} style={styles.closeButton}>
                Zavrieť
              </button>
            </div>

            <div style={styles.reportFilters}>
              <label style={styles.reportField}>
                <span>Dátum</span>
                <input
                  type="date"
                  value={reportDate}
                  onChange={event => {
                    setReportDate(event.target.value)
                    setReportData(null)
                  }}
                  style={styles.reportInput}
                />
              </label>
              <label style={styles.reportField}>
                <span>Jedlo</span>
                <select
                  value={reportMeal}
                  onChange={event => {
                    setReportMeal(event.target.value === 'VECERA' ? 'VECERA' : 'OBED')
                    setReportData(null)
                  }}
                  style={styles.reportInput}
                >
                  <option value="OBED">Obed</option>
                  <option value="VECERA">Večera</option>
                </select>
              </label>
            </div>

            <div style={styles.reportTypeGrid}>
              {(['UNISSUED', 'ISSUED', 'ENTITLED', 'CANCELLED'] as IssueReportType[]).map(type => (
                <button
                  key={type}
                  type="button"
                  onClick={() => selectReportType(type)}
                  disabled={reportLoading || reportPrinting}
                  style={{
                    ...styles.reportTypeButton,
                    ...(reportType === type ? styles.reportTypeButtonActive : {})
                  }}
                >
                  <b>{reportTypeLabel(type)}</b>
                  <span>{reportTypeHint(type)}</span>
                </button>
              ))}
            </div>

            <div style={styles.reportActions}>
              <button
                type="button"
                onClick={() => loadIssueReport()}
                disabled={reportLoading || reportPrinting}
                style={styles.secondaryButton}
              >
                {reportLoading ? 'Načítavam...' : 'Zobraziť'}
              </button>
              <button
                type="button"
                onClick={printIssueReport}
                disabled={reportLoading || reportPrinting}
                style={styles.printButton}
              >
                {reportPrinting ? 'Odosielam...' : 'Tlačiť na pásku'}
              </button>
            </div>

            {reportMessage && (
              <div style={reportMessageType === 'success' ? styles.printMessageOk : styles.printMessageError}>
                {reportMessage}
              </div>
            )}

            {reportData ? (
              <section style={styles.reportPreview}>
                <div style={styles.reportPreviewHeader}>
                  <div>
                    <b>{reportTypeLabel(reportData.type)}</b>
                    <span>{formatIssueDate(reportData.datum)} · {mealLabel(reportData.meal)}</span>
                  </div>
                  <strong>{reportData.summary.total}</strong>
                </div>

                <div style={styles.reportSummaryGrid}>
                  <span>MASO <b>{reportData.summary.MASO}</b></span>
                  <span>VEGE <b>{reportData.summary.VEGE}</b></span>
                  <span>DIÉTA <b>{reportData.summary.DIETA}</b></span>
                  {reportData.summary.NEZADANE > 0 && <span>NEZADANÉ <b>{reportData.summary.NEZADANE}</b></span>}
                </div>

                {reportData.rows.length === 0 ? (
                  <div style={styles.emptyHistory}>Report je prázdny.</div>
                ) : (
                  <div style={styles.reportRows}>
                    {groupIssueReportRows(reportData.rows.slice(0, 160)).map(section => (
                      <div key={section.name} style={styles.reportSection}>
                        <div style={styles.reportSectionHeader}>
                          <b>{section.name}</b>
                          <span>{section.rows.length} ks</span>
                        </div>
                        {section.rows.map((row, index) => (
                          <div key={`${row.userId}-${index}`} style={styles.reportRow}>
                            <div>
                              <b>{row.name || row.email || '-'}</b>
                            </div>
                            <div style={styles.reportRowMeta}>
                              <b>{choiceLabel(row.choice)}</b>
                              {row.issuedAt && <span>{formatTime(row.issuedAt)}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                    {reportData.rows.length > 160 && (
                      <div style={styles.cancelHint}>Zobrazených prvých 160 riadkov. Na pásku sa tlačí celý report.</div>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <div style={styles.emptyHistory}>Vyber typ reportu alebo stlač Zobraziť.</div>
            )}
          </div>
        </div>
      )}

      {issueDecision && (
        <div style={{ ...styles.modalBackdrop, ...styles.decisionBackdrop }}>
          <div style={styles.decisionModal}>
            <div style={styles.decisionHeader}>
              <div>
                <div style={styles.decisionKicker}>OPRÁVNENÁ OSOBA</div>
                <h2 style={styles.decisionTitle}>Vyber spôsob výdaja</h2>
                <p style={styles.decisionPerson}>
                  {issueDecision.personName || issueDecision.email || 'Bez mena'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeIssueDecision}
                disabled={loading}
                style={styles.closeButton}
              >
                Zavrieť
              </button>
            </div>

            <div style={styles.decisionList}>
              {issueDecision.bulkIssues.map(issue => (
                <button
                  key={issue.id}
                  type="button"
                  onClick={() => confirmIssueDecision('BULK', issue.id)}
                  disabled={loading}
                  style={styles.bulkDecisionButton}
                >
                  <span style={styles.decisionAction}>VYDAŤ HROMADNE</span>
                  <b style={styles.decisionGroup}>{issue.groupName || 'Skupina'}</b>
                  <span style={styles.decisionSummary}>
                    {personCountLabel(issue.count)}
                    {choiceSummaryLabel(issue.summary) ? ` · ${choiceSummaryLabel(issue.summary)}` : ''}
                  </span>
                  <span style={issue.includesScannedPerson
                    ? styles.decisionIncluded
                    : styles.decisionExcluded}
                  >
                    {issue.includesScannedPerson ? 'Vrátane porcie: ' : 'Bez porcie: '}
                    {issueDecision.personName || issueDecision.email || 'Bez mena'}
                  </span>
                </button>
              ))}

              <button
                type="button"
                onClick={() => confirmIssueDecision('INDIVIDUAL')}
                disabled={loading || !issueDecision.individual.available}
                style={{
                  ...styles.individualDecisionButton,
                  opacity: loading || !issueDecision.individual.available ? 0.5 : 1
                }}
              >
                <span style={styles.decisionAction}>
                  {issueDecision.individual.available
                    ? 'VYDAŤ IBA OSOBNE'
                    : issueDecision.individual.alreadyIssued
                      ? 'UŽ VYDANÉ OSOBNE'
                      : 'BEZ OSOBNÉHO NÁROKU'}
                </span>
                <b style={styles.decisionGroup}>
                  {issueDecision.personName || issueDecision.email || 'Bez mena'}
                </b>
                {issueDecision.choice && (
                  <span style={styles.decisionSummary}>1 x {choiceLabel(issueDecision.choice)}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {statsOpen && (
        <div style={styles.modalBackdrop} onClick={() => setStatsOpen(false)}>
          <div style={styles.statsModal} onClick={event => event.stopPropagation()}>
            <div style={styles.statsModalHeader}>
              <div>
                <h2 style={styles.sectionTitle}>Prehľad stravy</h2>
                <p style={styles.cancelHint}>{datum} · všetky terminály</p>
              </div>
              <button type="button" onClick={() => setStatsOpen(false)} style={styles.closeButton}>
                Zavrieť
              </button>
            </div>

            {statsLoading ? (
              <div style={styles.emptyHistory}>Načítavam aktuálny stav...</div>
            ) : statsError ? (
              <div style={styles.statsError}>{statsError}</div>
            ) : (
              <div style={styles.statsMealGrid}>
                {(['OBED', 'VECERA'] as Meal[]).map(meal => (
                  <section key={meal} style={styles.statsMealBox}>
                    <div style={styles.statsMealHeader}>
                      <h3 style={styles.statsMealTitle}>{mealLabel(meal)}</h3>
                      <b>{mealStats[meal].issued} / {mealStats[meal].total}</b>
                    </div>
                    <div style={styles.statsTableHeader}>
                      <span>Strava</span>
                      <span>Nárok</span>
                      <span>Vydané</span>
                    </div>
                    {(['MASO', 'VEGE', 'DIETA'] as const).map(choice => (
                      <div key={choice} style={styles.statsTableRow}>
                        <b>{choiceLabel(choice)}</b>
                        <span>{mealStats[meal][choice].total}</span>
                        <span>{mealStats[meal][choice].issued}</span>
                      </div>
                    ))}
                    {(mealStats[meal].NEZADANE.total > 0 || mealStats[meal].NEZADANE.issued > 0) && (
                      <div style={styles.statsTableRow}>
                        <b>NEZADANÉ</b>
                        <span>{mealStats[meal].NEZADANE.total}</span>
                        <span>{mealStats[meal].NEZADANE.issued}</span>
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}

            <button type="button" onClick={refreshStats} disabled={statsLoading} style={styles.secondaryButton}>
              {statsLoading ? 'Načítavam...' : 'Obnoviť stav'}
            </button>
          </div>
        </div>
      )}

      {fullMode && (
      <section style={styles.actionsRow}>
        <button type="button" onClick={() => setCancelOpen(true)} style={styles.cancelButton}>
          Storno výdajov
        </button>
        {cancelOpen && (
          <div style={styles.modalBackdrop} onClick={() => setCancelOpen(false)}>
            <div style={styles.cancelBox} onClick={event => event.stopPropagation()}>
          <div style={styles.cancelHeader}>
            <div>
              <h2 style={styles.sectionTitle}>Storno posledných výdajov</h2>
              <p style={styles.cancelHint}>
                {online ? 'Vyber výdaj alebo konkrétne osoby.' : 'Vyber výdaj alebo osoby. Storno sa zosynchronizuje po pripojení.'}
              </p>
            </div>

            {!online && (
              <button
                type="button"
                onClick={cancelLastOfflineIssued}
                disabled={cancelLoading}
                style={{
                  ...styles.cancelButton,
                  opacity: cancelLoading ? 0.45 : 1
                }}
              >
                {cancelLoading ? 'Stornujem...' : 'Stornovať posledný offline'}
              </button>
            )}
            <button
              type="button"
              onClick={cancelSelectedIssued}
              disabled={!selectedCancelItems.length || cancelLoading}
              style={{
                ...styles.cancelButton,
                opacity: !selectedCancelItems.length || cancelLoading ? 0.45 : 1
              }}
            >
              {cancelLoading ? 'Stornujem...' : `Stornovať (${selectedCancelItems.length})`}
            </button>
            <button
              type="button"
              onClick={saveChoiceChanges}
              disabled={!changedChoiceCount || editLoading}
              style={{
                ...styles.saveButton,
                opacity: !changedChoiceCount || editLoading ? 0.45 : 1
              }}
            >
              {editLoading ? 'Ukladám...' : `Uložiť úpravy (${changedChoiceCount})`}
            </button>
          </div>

          {recentIssued.length === 0 ? (
            <div style={styles.emptyHistory}>Zatiaľ nie je čo stornovať.</div>
          ) : (
            <div style={styles.cancelList}>
              {recentIssued.map(item => {
                const isBulk = item.itemType === 'BULK' && !!item.children?.length

                if (isBulk) {
                  return (
                    <div key={item.issuedId} style={styles.bulkCancelItem}>
                      <label style={styles.bulkCancelHeader}>
                        <input
                          type="checkbox"
                          checked={selectedCancelIds.includes(item.issuedId)}
                          onChange={() => toggleBulkCancelSelection(item)}
                          style={styles.cancelCheckbox}
                        />
                        <span>
                          <b>{item.groupName || item.personName || 'Hromadný výdaj'}</b>
                          <em>{mealLabel(item.typJedla)} · {formatTime(item.issuedAt)} · {item.children?.length || 0} osôb</em>
                        </span>
                      </label>
                      <details style={styles.bulkDetails}>
                        <summary style={styles.bulkSummary}>Zobraziť osoby</summary>
                        <div style={styles.bulkChildren}>
                          {(item.children || []).map(child => (
                            <div key={child.issuedId} style={styles.childEditRow}>
                              <input
                                type="checkbox"
                                checked={selectedCancelIds.includes(child.issuedId)}
                                onChange={() => toggleBulkChildCancelSelection(item, child)}
                                style={styles.cancelCheckbox}
                                aria-label={`Stornovať ${child.personName || child.email || 'osobu'}`}
                              />
                              <span style={styles.cancelPersonText}>
                                <b>{child.personName || child.email || '-'}</b>
                                <em>{child.email || choiceLabel(child.choice)}</em>
                              </span>
                              <select
                                value={editChoices[child.issuedId] || child.choice || ''}
                                onChange={event => setEditChoices(prev => ({
                                  ...prev,
                                  [child.issuedId]: event.target.value
                                }))}
                                style={styles.choiceSelect}
                              >
                                <option value="" disabled>NEZADANÉ</option>
                                <option value="MASO">MASO</option>
                                <option value="VEGE">VEGE</option>
                                <option value="DIETA">DIÉTA</option>
                              </select>
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  )
                }

                return (
                  <label key={item.issuedId} style={styles.cancelItem}>
                    <input
                      type="checkbox"
                      checked={selectedCancelIds.includes(item.issuedId)}
                      onChange={() => toggleCancelSelection(item.issuedId)}
                      style={styles.cancelCheckbox}
                    />
                    <span style={styles.cancelPersonText}>
                      <b>{item.personName || item.email || '-'}</b>
                      <em>{mealLabel(item.typJedla)} · {formatTime(item.issuedAt)}</em>
                    </span>
                    <select
                      value={editChoices[item.issuedId] || item.choice || ''}
                      onChange={event => setEditChoices(prev => ({
                        ...prev,
                        [item.issuedId]: event.target.value
                      }))}
                      style={styles.choiceSelect}
                    >
                      <option value="" disabled>NEZADANÉ</option>
                      <option value="MASO">MASO</option>
                      <option value="VEGE">VEGE</option>
                      <option value="DIETA">DIÉTA</option>
                    </select>
                  </label>
                )
              })}
            </div>
          )}
            </div>
          </div>
        )}
      </section>
      )}

      {isMobile && (
        <section style={styles.mobileNavStack}>
          <div style={styles.mobileActionRow}>
            <Link href="/dashboard" style={styles.mobileBackButton}>Späť</Link>

            <button
              type="button"
              onClick={() => setSettingsOpen(prev => !prev)}
              style={styles.mobileSettingsButton}
            >
              Nastavenie výdaja
            </button>
          </div>

          {settingsOpen && (
            <div style={styles.mobileSettingsPanel}>
              <label style={styles.field}>
                <span>Dátum</span>
                <input
                  type="date"
                  value={datum}
                  onChange={event => updateDatum(event.target.value)}
                  style={styles.dateInput}
                />
              </label>

              <div style={styles.mealSwitch}>
                {(['OBED', 'VECERA'] as Meal[]).map(meal => (
                  <button
                    key={meal}
                    type="button"
                    onClick={() => updateTypJedla(meal)}
                    style={{
                      ...styles.mealButton,
                      ...(typJedla === meal ? styles.mealButtonActive : {})
                    }}
                  >
                    {mealLabel(meal)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {fullMode && activeIssues.length > 0 && (
        <section style={styles.activeBox}>
          <h2 style={styles.sectionTitle}>Aktívne prípravy</h2>
          <div style={styles.activeList}>
            {activeIssues.map(issue => (
              <div key={issue.id} style={{ ...styles.activeIssue, ...(isMobile ? styles.activeIssueMobile : {}) }}>
                <b>{mealLabel(issue.typJedla)}</b>
                <span>{issue.groupName}</span>
                <em>{issueStatusLabel(issue.status)}</em>
              </div>
            ))}
          </div>
        </section>
      )}

      <section style={styles.historyBox}>
        <h2 style={styles.sectionTitle}>Posledné načítania</h2>
        {history.length === 0 ? (
          <div style={styles.emptyHistory}>Zatiaľ bez záznamu.</div>
        ) : (
          <div style={styles.historyList}>
            {history.map(item => (
              <div key={item.id} style={{
                ...styles.historyItem,
                ...(isMobile ? styles.historyItemMobile : {}),
                ...(item.tone === 'success'
                  ? styles.historySuccess
                  : item.tone === 'warning'
                    ? styles.historyWarning
                    : styles.historyError)
              }}>
                <div style={styles.historyText}>
                  <b>{historyStatusLabel(item)}</b>
                  <span>{historyDetail(item)}</span>
                </div>
                <em>{formatTime(item.issuedAt)}</em>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  )
}

const baseButton: CSSProperties = {
  minHeight: 56,
  borderRadius: 8,
  border: '1px solid #111827',
  fontSize: 17,
  fontWeight: 900,
  cursor: 'pointer'
}

const styles: Record<string, CSSProperties> = {
  page: {
    minHeight: '100vh',
    background: '#f3f4f6',
    color: '#111827',
    fontFamily: 'Arial, Helvetica, sans-serif',
    padding: 12,
    display: 'grid',
    gap: 12,
    maxWidth: 1120,
    margin: '0 auto'
  },
  pageMobile: {
    padding: 6,
    gap: 6,
    maxWidth: '100%',
    width: '100%',
    boxSizing: 'border-box'
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    background: '#111827',
    color: '#fff',
    borderRadius: 8,
    padding: 16
  },
  headerMobile: {
    alignItems: 'flex-start',
    padding: '7px 9px',
    gap: 4
  },
  mobileHeaderText: {
    minWidth: 0
  },
  kicker: {
    color: '#86efac',
    fontSize: 12,
    fontWeight: 900,
    letterSpacing: 0
  },
  title: {
    margin: 0,
    fontSize: 34,
    lineHeight: 1.05,
    fontWeight: 950
  },
  titleMobile: {
    fontSize: 21
  },
  actor: {
    marginTop: 6,
    color: '#d1d5db',
    fontSize: 14,
    fontWeight: 750
  },
  actorMobile: {
    marginTop: 3,
    fontSize: 12
  },
  backButton: {
    ...baseButton,
    minHeight: 48,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#fff',
    color: '#111827',
    textDecoration: 'none',
    padding: '0 16px'
  },
  toolbar: {
    display: 'grid',
    gridTemplateColumns: 'minmax(170px, 230px) 1fr',
    gap: 10,
    alignItems: 'end'
  },
  mobileNavStack: {
    display: 'grid',
    gap: 6,
    width: '100%',
    minWidth: 0
  },
  mobileActionRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(78px, 0.38fr) minmax(0, 1fr)',
    gap: 6,
    width: '100%',
    minWidth: 0
  },
  mobileBackButton: {
    ...baseButton,
    minHeight: 42,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#f59e0b',
    borderColor: '#d97706',
    color: '#111827',
    textDecoration: 'none',
    padding: '0 10px',
    width: '100%',
    boxSizing: 'border-box',
    fontSize: 14
  },
  mobileSettingsButton: {
    ...baseButton,
    minHeight: 42,
    background: '#2563eb',
    borderColor: '#1d4ed8',
    color: '#fff',
    padding: '0 10px',
    width: '100%',
    boxSizing: 'border-box',
    textAlign: 'center',
    fontSize: 14
  },
  mobileSettingsPanel: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 10,
    display: 'grid',
    gap: 10,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box'
  },
  field: {
    display: 'grid',
    gap: 5,
    fontSize: 13,
    fontWeight: 850
  },
  dateInput: {
    height: 56,
    borderRadius: 8,
    border: '1px solid #cbd5e1',
    padding: '0 12px',
    fontSize: 17,
    fontWeight: 850,
    background: '#fff',
    color: '#111827'
  },
  mealSwitch: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 10
  },
  mealButton: {
    ...baseButton,
    background: '#fff',
    color: '#111827'
  },
  mealButtonActive: {
    background: '#2563eb',
    color: '#fff',
    borderColor: '#1d4ed8'
  },
  scanGrid: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.15fr) minmax(280px, 0.85fr)',
    gap: 12
  },
  scanGridMobile: {
    gridTemplateColumns: '1fr',
    gap: 6,
    width: '100%',
    minWidth: 0
  },
  scanPanel: {
    background: '#fff',
    borderRadius: 8,
    border: '1px solid #e5e7eb',
    padding: 14,
    display: 'grid',
    gap: 12
  },
  scanPanelMobile: {
    padding: 8,
    gap: 7,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box'
  },
  scanTop: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 10,
    alignItems: 'center'
  },
  scanTopMobile: {
    alignItems: 'flex-start'
  },
  scanLabel: {
    fontSize: 13,
    color: '#64748b',
    fontWeight: 850
  },
  scanMeal: {
    margin: 0,
    fontSize: 32,
    fontWeight: 950,
    lineHeight: 1.05
  },
  scanMealMobile: {
    fontSize: 20
  },
  liveBadge: {
    borderRadius: 999,
    background: '#dcfce7',
    color: '#166534',
    padding: '8px 12px',
    fontSize: 13,
    fontWeight: 950
  },
  liveBadgeMobile: {
    padding: '6px 8px',
    fontSize: 11
  },
  qrInput: {
    width: '100%',
    boxSizing: 'border-box',
    height: 68,
    borderRadius: 8,
    border: '2px solid #111827',
    padding: '0 14px',
    fontSize: 22,
    fontWeight: 900,
    outline: 'none'
  },
  qrInputMobile: {
    height: 58,
    fontSize: 18
  },
  primaryButton: {
    ...baseButton,
    minHeight: 64,
    background: '#16a34a',
    borderColor: '#15803d',
    color: '#fff',
    fontSize: 20
  },
  primaryButtonMobile: {
    minHeight: 58,
    fontSize: 18
  },
  cameraActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap'
  },
  cameraActionsMobile: {
    display: 'grid',
    gridTemplateColumns: '1fr',
    gap: 5
  },
  secondaryButton: {
    ...baseButton,
    background: '#111827',
    color: '#fff',
    padding: '0 14px'
  },
  cameraToggleMobile: {
    width: '100%',
    minHeight: 48,
    fontSize: 16
  },
  cameraStatus: {
    color: '#475569',
    fontSize: 13,
    fontWeight: 750
  },
  cameraStatusMobile: {
    fontSize: 11
  },
  offlineNotice: {
    borderRadius: 8,
    border: '1px solid #fed7aa',
    background: '#fff7ed',
    color: '#9a3412',
    padding: '8px 10px',
    fontSize: 12,
    fontWeight: 850,
    lineHeight: 1.25
  },
  cameraBox: {
    position: 'relative',
    width: '100%',
    height: 280,
    background: '#020617',
    borderRadius: 8,
    overflow: 'hidden'
  },
  cameraBoxMobile: {
    height: 'min(39vh, 330px)',
    minHeight: 210,
    width: '100%',
    minWidth: 0
  },
  cameraVideo: {
    width: '100%',
    height: '100%',
    objectFit: 'cover'
  },
  cameraFrame: {
    position: 'absolute',
    inset: '13% 18%',
    border: '4px solid',
    borderRadius: 12,
    pointerEvents: 'none',
    boxShadow: '0 0 0 999px rgba(2,6,23,0.22)'
  },
  cameraOverlay: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: 16,
    color: '#fff',
    fontSize: 14,
    fontWeight: 900,
    background: 'rgba(2,6,23,0.58)'
  },
  scanFlashOverlay: {
    position: 'absolute',
    inset: 0,
    zIndex: 2,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: '#fff',
    fontSize: 34,
    fontWeight: 950,
    letterSpacing: 0,
    textShadow: '0 2px 12px rgba(0,0,0,0.45)',
    pointerEvents: 'none'
  },
  torchButton: {
    position: 'absolute',
    zIndex: 3,
    right: 10,
    bottom: 10,
    border: 0,
    borderRadius: 999,
    padding: '9px 12px',
    fontSize: 12,
    fontWeight: 950,
    cursor: 'pointer'
  },
  hiddenCanvas: {
    display: 'none'
  },
  resultPanel: {
    minHeight: 260,
    borderRadius: 8,
    border: '1px solid #e5e7eb',
    padding: 18,
    background: '#fff',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 10
  },
  resultPanelMobile: {
    minHeight: 98,
    padding: 10,
    gap: 5,
    width: '100%',
    minWidth: 0,
    boxSizing: 'border-box'
  },
  tone_success: {
    background: '#dcfce7',
    borderColor: '#22c55e',
    color: '#14532d'
  },
  tone_error: {
    background: '#fee2e2',
    borderColor: '#ef4444',
    color: '#7f1d1d'
  },
  tone_warning: {
    background: '#fef3c7',
    borderColor: '#f59e0b',
    color: '#78350f'
  },
  resultEmpty: {
    fontSize: 28,
    fontWeight: 950
  },
  resultEmptyMobile: {
    fontSize: 18
  },
  resultHint: {
    fontSize: 14,
    fontWeight: 750,
    color: '#475569'
  },
  resultHintMobile: {
    fontSize: 11
  },
  resultStatus: {
    fontSize: 36,
    fontWeight: 950,
    lineHeight: 1
  },
  resultStatusMobile: {
    fontSize: 23,
    lineHeight: 1.05
  },
  resultName: {
    fontSize: 26,
    fontWeight: 950
  },
  resultNameMobile: {
    fontSize: 18
  },
  resultSub: {
    fontSize: 15,
    fontWeight: 750
  },
  badges: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8
  },
  badge: {
    background: '#111827',
    color: '#fff',
    borderRadius: 999,
    padding: '7px 10px',
    fontSize: 13,
    fontWeight: 950
  },
  resultTime: {
    fontSize: 20,
    fontWeight: 950
  },
  statsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: 10
  },
  statsGridWithPrint: {
    gridTemplateColumns: 'repeat(5, minmax(0, 1fr))'
  },
  statsGridMobile: {
    gridTemplateColumns: '1fr',
    gap: 8
  },
  statBoxGreen: {
    background: '#dcfce7',
    border: '1px solid #86efac',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gap: 6
  },
  statBoxRed: {
    background: '#fee2e2',
    border: '1px solid #fecaca',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gap: 6
  },
  statsButton: {
    ...baseButton,
    background: '#2563eb',
    borderColor: '#1d4ed8',
    color: '#fff',
    padding: '0 14px'
  },
  printButton: {
    ...baseButton,
    background: '#111827',
    borderColor: '#020617',
    color: '#fff',
    padding: '0 14px'
  },
  reportsButton: {
    ...baseButton,
    background: '#7c3aed',
    borderColor: '#6d28d9',
    color: '#fff',
    padding: '0 14px'
  },
  actionsRow: {
    display: 'grid'
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 50,
    background: 'rgba(15, 23, 42, 0.55)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 8,
    padding: 'max(8px, env(safe-area-inset-top)) 8px 8px',
    overflowY: 'auto'
  },
  printBackdrop: {
    padding: 'calc(env(safe-area-inset-top, 0px) + 42px) 8px 8px',
    overflow: 'hidden',
    overscrollBehavior: 'contain'
  },
  decisionBackdrop: {
    zIndex: 70
  },
  decisionModal: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 14,
    display: 'grid',
    gap: 14,
    width: 'min(720px, 100%)',
    maxHeight: '92vh',
    overflowY: 'auto'
  },
  decisionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'start',
    gap: 12
  },
  decisionKicker: {
    color: '#166534',
    fontSize: 12,
    fontWeight: 950
  },
  decisionTitle: {
    margin: '3px 0 0',
    fontSize: 27,
    fontWeight: 950
  },
  decisionPerson: {
    margin: '6px 0 0',
    color: '#475569',
    fontSize: 16,
    fontWeight: 850
  },
  decisionList: {
    display: 'grid',
    gap: 10
  },
  bulkDecisionButton: {
    minHeight: 112,
    border: '2px solid #15803d',
    borderRadius: 8,
    background: '#dcfce7',
    color: '#14532d',
    padding: 14,
    display: 'grid',
    gap: 5,
    textAlign: 'left',
    cursor: 'pointer'
  },
  individualDecisionButton: {
    minHeight: 96,
    border: '2px solid #1d4ed8',
    borderRadius: 8,
    background: '#dbeafe',
    color: '#1e3a8a',
    padding: 14,
    display: 'grid',
    gap: 5,
    textAlign: 'left',
    cursor: 'pointer'
  },
  decisionAction: {
    fontSize: 19,
    fontWeight: 950
  },
  decisionGroup: {
    fontSize: 25,
    lineHeight: 1.05
  },
  decisionSummary: {
    fontSize: 15,
    fontWeight: 850
  },
  decisionIncluded: {
    color: '#166534',
    fontSize: 15,
    fontWeight: 950
  },
  decisionExcluded: {
    color: '#b91c1c',
    fontSize: 15,
    fontWeight: 950
  },
  statsModal: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gap: 12,
    width: 'min(720px, 100%)',
    maxHeight: '86vh',
    overflowY: 'auto'
  },
  printModal: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gridTemplateRows: 'auto auto auto auto auto minmax(0, 1fr) auto',
    gap: 9,
    width: 'min(1080px, calc(100vw - 16px))',
    maxHeight: 'calc(100dvh - env(safe-area-inset-top, 0px) - 50px)',
    overflow: 'hidden',
    overscrollBehavior: 'contain',
    touchAction: 'auto'
  },
  reportModal: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gap: 12,
    width: 'min(860px, 100%)',
    maxHeight: '90vh',
    overflowY: 'auto'
  },
  statsModalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12
  },
  closeButton: {
    ...baseButton,
    minHeight: 44,
    background: '#fff',
    color: '#111827',
    padding: '0 12px'
  },
  statsMealGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
    gap: 10
  },
  statsMealBox: {
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 10,
    display: 'grid',
    gap: 8
  },
  statsMealHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8
  },
  statsMealTitle: {
    margin: 0,
    fontSize: 18
  },
  statsTableHeader: {
    display: 'grid',
    gridTemplateColumns: '1fr 72px 72px',
    gap: 8,
    color: '#64748b',
    fontSize: 12,
    fontWeight: 850
  },
  statsTableRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 72px 72px',
    gap: 8,
    borderTop: '1px solid #e5e7eb',
    paddingTop: 8,
    fontSize: 15
  },
  statsError: {
    background: '#fee2e2',
    border: '1px solid #fecaca',
    borderRadius: 8,
    color: '#991b1b',
    padding: 10,
    fontWeight: 800
  },
  reportFilters: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: 10
  },
  reportField: {
    display: 'grid',
    gap: 5,
    fontSize: 12,
    fontWeight: 900,
    color: '#475569'
  },
  reportInput: {
    minHeight: 42,
    border: '1px solid #d1d5db',
    borderRadius: 8,
    padding: '0 10px',
    fontSize: 15,
    fontWeight: 850,
    color: '#111827',
    background: '#fff'
  },
  reportTypeGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: 10
  },
  reportTypeButton: {
    border: '1px solid #ddd6fe',
    borderRadius: 8,
    background: '#f8f5ff',
    color: '#2e1065',
    padding: 12,
    display: 'grid',
    gap: 4,
    textAlign: 'left',
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 850
  },
  reportTypeButtonActive: {
    background: '#ede9fe',
    borderColor: '#7c3aed',
    boxShadow: '0 0 0 2px rgba(124, 58, 237, 0.15)'
  },
  reportActions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'flex-end'
  },
  reportPreview: {
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 10,
    display: 'grid',
    gap: 10
  },
  reportPreviewHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 10,
    alignItems: 'center',
    fontSize: 15
  },
  reportSummaryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
    gap: 8
  },
  reportRows: {
    display: 'grid',
    gap: 6
  },
  reportSection: {
    display: 'grid',
    gap: 6
  },
  reportSectionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 10,
    alignItems: 'center',
    background: '#f1f5f9',
    border: '1px solid #e2e8f0',
    borderRadius: 8,
    padding: '7px 9px',
    fontSize: 13,
    color: '#0f172a'
  },
  reportRow: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gap: 10,
    alignItems: 'center',
    borderTop: '1px solid #e5e7eb',
    paddingTop: 7,
    fontSize: 13
  },
  reportRowMeta: {
    display: 'grid',
    justifyItems: 'end',
    gap: 2,
    whiteSpace: 'nowrap'
  },
  printMessageOk: {
    background: '#dcfce7',
    border: '1px solid #86efac',
    borderRadius: 8,
    color: '#14532d',
    padding: 10,
    fontSize: 14,
    fontWeight: 850
  },
  printMessageError: {
    background: '#fee2e2',
    border: '1px solid #fecaca',
    borderRadius: 8,
    color: '#991b1b',
    padding: 10,
    fontSize: 14,
    fontWeight: 850
  },
  printList: {
    display: 'grid',
    gap: 8
  },
  printScrollArea: {
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    WebkitOverflowScrolling: 'touch',
    touchAction: 'pan-y',
    paddingRight: 2
  },
  printSearchRow: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gap: 8,
    alignItems: 'center'
  },
  printScanRibbon: {
    minHeight: 34,
    border: '1px solid',
    borderRadius: 0,
    padding: '5px 10px',
    paddingTop: 'calc(env(safe-area-inset-top, 0px) + 5px)',
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    gap: 8,
    alignItems: 'center',
    width: '100%',
    color: '#fff',
    fontSize: 12,
    fontWeight: 950,
    overflow: 'hidden',
    boxShadow: '0 6px 18px rgba(15, 23, 42, 0.18)'
  },
  printScanRibbonOverlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 90,
    width: 'auto'
  },
  printScanStatusText: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap'
  },
  printControlBox: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: 8,
    alignItems: 'stretch'
  },
  printControlBoxMobile: {
    gridTemplateColumns: '1fr'
  },
  printControlGroup: {
    display: 'grid',
    gridTemplateColumns: '70px 1fr',
    gap: 6,
    alignItems: 'center',
    minWidth: 0
  },
  printControlLabel: {
    color: '#334155',
    fontSize: 12,
    fontWeight: 950,
    whiteSpace: 'nowrap'
  },
  printControlButtons: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: 5,
    minWidth: 0
  },
  printStopButton: {
    ...baseButton,
    minHeight: 34,
    width: '100%',
    background: '#dc2626',
    borderColor: '#b91c1c',
    color: '#fff',
    padding: '0 8px',
    fontSize: 12,
    whiteSpace: 'nowrap'
  },
  printCancelButton: {
    ...baseButton,
    minHeight: 34,
    width: '100%',
    background: '#7f1d1d',
    borderColor: '#7f1d1d',
    color: '#fff',
    padding: '0 8px',
    fontSize: 12,
    whiteSpace: 'nowrap'
  },
  printResumeButton: {
    ...baseButton,
    minHeight: 34,
    width: '100%',
    background: '#fff',
    borderColor: '#cbd5e1',
    color: '#0f172a',
    padding: '0 8px',
    fontSize: 12,
    whiteSpace: 'nowrap'
  },
  printScopeTabs: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 6,
    background: '#f1f5f9',
    border: '1px solid #e2e8f0',
    borderRadius: 8,
    padding: 4
  },
  printScopeTab: {
    ...baseButton,
    minHeight: 38,
    borderRadius: 6,
    background: 'transparent',
    borderColor: 'transparent',
    color: '#475569',
    fontSize: 14
  },
  printScopeTabActive: {
    background: '#fff',
    borderColor: '#cbd5e1',
    color: '#111827',
    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.08)'
  },
  printSearchInput: {
    width: '100%',
    minHeight: 44,
    border: '1px solid #cbd5e1',
    borderRadius: 8,
    padding: '0 12px',
    fontSize: 15,
    fontWeight: 750,
    outline: 'none'
  },
  printPageSizeSelect: {
    minHeight: 44,
    border: '1px solid #cbd5e1',
    borderRadius: 8,
    padding: '0 10px',
    fontSize: 14,
    fontWeight: 800,
    background: '#fff'
  },
  printListMeta: {
    color: '#64748b',
    fontSize: 12,
    fontWeight: 800
  },
  printPager: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'space-between'
  },
  printPagerButton: {
    ...baseButton,
    minHeight: 34,
    background: '#111827',
    color: '#fff',
    padding: '0 10px',
    fontSize: 12
  },
  printItem: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gap: 10,
    alignItems: 'center',
    background: '#f8fafc',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 10
  },
  printItemText: {
    display: 'grid',
    gap: 3,
    minWidth: 0,
    fontSize: 13,
    fontWeight: 800
  },
  printItemActions: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'flex-end'
  },
  printItemButton: {
    ...baseButton,
    minHeight: 36,
    background: '#16a34a',
    borderColor: '#15803d',
    color: '#fff',
    padding: '0 11px',
    fontSize: 13
  },
  printItemJournalButton: {
    ...baseButton,
    minHeight: 36,
    background: '#111827',
    borderColor: '#111827',
    color: '#fff',
    padding: '0 11px',
    fontSize: 13
  },
  cancelBox: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12,
    display: 'grid',
    gap: 10,
    width: 'min(560px, 100%)',
    maxHeight: '86vh',
    overflowY: 'auto'
  },
  cancelHeader: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gap: 10,
    alignItems: 'center'
  },
  cancelHint: {
    margin: 0,
    color: '#64748b',
    fontSize: 13,
    fontWeight: 750
  },
  cancelButton: {
    ...baseButton,
    background: '#f59e0b',
    borderColor: '#d97706',
    color: '#111827',
    padding: '0 14px'
  },
  saveButton: {
    ...baseButton,
    background: '#16a34a',
    borderColor: '#15803d',
    color: '#fff',
    padding: '0 14px'
  },
  cancelList: {
    display: 'grid',
    gap: 8
  },
  cancelItem: {
    minHeight: 52,
    display: 'grid',
    gridTemplateColumns: '28px 1fr 110px',
    alignItems: 'center',
    gap: 10,
    borderRadius: 8,
    background: '#f8fafc',
    padding: '8px 10px',
    fontSize: 13,
    fontWeight: 850
  },
  cancelCheckbox: {
    width: 22,
    height: 22
  },
  bulkCancelItem: {
    borderRadius: 8,
    background: '#f8fafc',
    padding: 10,
    display: 'grid',
    gap: 8
  },
  bulkCancelHeader: {
    minHeight: 52,
    display: 'grid',
    gridTemplateColumns: '28px 1fr',
    alignItems: 'center',
    gap: 10,
    fontSize: 13,
    fontWeight: 850
  },
  bulkDetails: {
    display: 'grid',
    gap: 8
  },
  bulkSummary: {
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 950,
    color: '#1d4ed8'
  },
  bulkChildren: {
    display: 'grid',
    gap: 8
  },
  childEditRow: {
    display: 'grid',
    gridTemplateColumns: '28px 1fr 110px',
    alignItems: 'center',
    gap: 10,
    background: '#fff',
    borderRadius: 8,
    padding: 8,
    fontSize: 13,
    fontWeight: 850
  },
  cancelPersonText: {
    display: 'grid',
    gap: 3,
    minWidth: 0
  },
  choiceSelect: {
    height: 42,
    borderRadius: 8,
    border: '1px solid #cbd5e1',
    background: '#fff',
    color: '#111827',
    fontSize: 16,
    fontWeight: 900,
    padding: '0 8px'
  },
  activeBox: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12
  },
  sectionTitle: {
    margin: '0 0 10px 0',
    fontSize: 20,
    fontWeight: 950
  },
  activeList: {
    display: 'grid',
    gap: 8
  },
  activeIssue: {
    display: 'grid',
    gridTemplateColumns: '90px 1fr auto',
    gap: 10,
    alignItems: 'center',
    background: '#f8fafc',
    borderRadius: 8,
    padding: 10,
    fontSize: 14
  },
  activeIssueMobile: {
    gridTemplateColumns: '1fr',
    gap: 6
  },
  historyBox: {
    background: '#fff',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    padding: 12
  },
  emptyHistory: {
    color: '#64748b',
    fontSize: 14,
    fontWeight: 750
  },
  historyList: {
    display: 'grid',
    gap: 8
  },
  historyItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderRadius: 8,
    padding: 10,
    fontSize: 13
  },
  historyItemMobile: {
    alignItems: 'flex-start',
    flexDirection: 'column',
    gap: 6
  },
  historyText: {
    display: 'grid',
    gap: 3
  },
  historySuccess: {
    background: '#dcfce7'
  },
  historyWarning: {
    background: '#fef3c7'
  },
  historyError: {
    background: '#fee2e2'
  }
}
