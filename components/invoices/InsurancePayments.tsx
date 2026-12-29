'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { formatCurrency } from '@/lib/utils'
import { CODE_LABELS, unpaidUnits, type DayResult, type DayStatus } from '@/lib/remittance/compare'
import { callApi, errorText, NO_ANSWER, readReply } from './remittanceApi'

// globals.css forces one dark text colour on everything inside `bg-white`, and white
// on every heading. Cards here use bg-[#fff] and plain divs so that red, amber and
// green keep their meaning.

interface ReviewChild {
  memberId: string
  memberName: string
  clientId: string | null
  link: 'saved' | 'suggested' | 'none'
  matchedDays: number
  totalDays: number
  units: number
  paid: number
  days: DayResult[]
}

interface Review {
  payer: string
  documentNo: string
  statementDate: string
  netPaid: number
  lineCount: number
  /** Read from pictures of the paper. */
  scanned?: boolean
  savedId: string | null
  children: ReviewChild[]
  clients: { id: string; name: string; active: boolean }[]
}

interface StatementRow {
  id: string
  payer: string
  documentNo: string
  statementDate: string
  netPaid: number
  childCount: number
  childName: string | null
  lineCount: number
  deniedCount: number
  from: string | null
  to: string | null
  canRemove: boolean
}

type Choices = Record<string, string> // '' = not chosen, NOT_HERE = not in this app

interface Pending {
  key: string
  file: File
  state: 'reading' | 'ready' | 'error' | 'saving'
  error?: string
  review?: Review
  choices: Choices
}

const NOT_HERE = 'NOT_HERE'
const API = '/api/insurance-payments'

const STATUS: Record<DayStatus, { label: string; className: string }> = {
  match: { label: 'Matches timesheet', className: 'bg-green-100 text-green-800' },
  not_paid: { label: 'Not paid', className: 'bg-red-100 text-red-800' },
  denied: { label: 'Denied', className: 'bg-red-100 text-red-800' },
  paid_less: { label: 'Paid less than timesheet', className: 'bg-amber-100 text-amber-800' },
  paid_more: { label: 'Paid more than timesheet', className: 'bg-amber-100 text-amber-800' },
  no_timesheet: { label: 'No timesheet for this day', className: 'bg-amber-100 text-amber-800' },
  date_differs: { label: 'Date differs', className: 'bg-blue-100 text-blue-800' },
}

const payerName = (p: string) => (p === 'MVP' ? 'MVP' : 'Medicaid')
const showDay = (d: string | null) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : '—')
const num = (n: number) => String(Math.round(n * 100) / 100)
const hours = (units: number) => `${num(units / 4)} hrs`
const service = (code: string) => (CODE_LABELS[code] ? `${CODE_LABELS[code]} (${code})` : code)
const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function Units({ units }: { units: number }) {
  return (
    <>
      {hours(units)} <span className="text-gray-400">({num(units)} units)</span>
    </>
  )
}

function linksFrom(choices: Choices): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const [id, v] of Object.entries(choices)) if (v) out[id] = v === NOT_HERE ? null : v
  return out
}

function choicesFrom(review: Review): Choices {
  const out: Choices = {}
  for (const c of review.children) out[c.memberId] = c.clientId ?? (c.link === 'saved' ? NOT_HERE : '')
  return out
}

const isComplete = (p: Pending) =>
  p.state === 'ready' && !!p.review && !p.review.savedId && p.review.children.every((c) => p.choices[c.memberId])

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message) || fallback

export function InsurancePayments() {
  const [tab, setTab] = useState<'files' | 'overview'>('files')
  return (
    <div className="px-4 py-6 sm:px-0">
      <h1 className="text-3xl font-bold">Insurance payments</h1>
      <p className="mt-1 mb-6">
        Upload what Medicaid or MVP paid. Each day is checked against the timesheets, and the ABA Tracker then shows those
        hours as paid.
      </p>
      <div className="flex space-x-2 mb-4" role="tablist">
        {(
          [
            ['files', 'Uploaded files'],
            ['overview', 'Paid and not paid'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`px-4 py-2 rounded-md text-sm font-medium ${
              tab === id ? 'bg-white text-gray-900' : 'bg-gray-900 text-white hover:bg-gray-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'files' ? <Files /> : <Overview />}
    </div>
  )
}

/* ── Upload, review and the list of saved files ── */

function Files() {
  const [pending, setPending] = useState<Pending[]>([])
  const [statements, setStatements] = useState<StatementRow[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [savingAll, setSavingAll] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const res = await callApi<{ statements: StatementRow[] }>(API)
      if (!res.ok) throw new Error(errorText(res.body, 'The saved files could not be loaded.'))
      setStatements(res.body.statements)
      setLoadError('')
    } catch (e) {
      setLoadError(messageOf(e, 'The saved files could not be loaded.'))
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const patch = (key: string, change: Partial<Pending>) =>
    setPending((list) => list.map((p) => (p.key === key ? { ...p, ...change } : p)))

  const read = async (key: string, file: File, choices?: Choices) => {
    const body = new FormData()
    body.append('file', file)
    if (choices) body.append('links', JSON.stringify(linksFrom(choices)))
    try {
      let res = await callApi<Review & { reading?: boolean }>(`${API}/preview`, { method: 'POST', body })
      // A long scan answers "still reading": ask again until it is done.
      while (res.ok && res.body.reading) {
        res = await callApi<Review & { reading?: boolean }>(`${API}/preview`, { method: 'POST', body })
      }
      if (!res.ok) {
        patch(key, { state: 'error', error: errorText(res.body, 'The file could not be read.') })
        return
      }
      patch(key, { state: 'ready', review: res.body, choices: choices ?? choicesFrom(res.body) })
    } catch (e) {
      patch(key, { state: 'error', error: messageOf(e, NO_ANSWER) })
    }
  }

  const addFiles = async (files: FileList | null) => {
    const added = Array.from(files ?? []).map((file, i): Pending => ({
      key: `${Date.now()}-${i}-${file.name}`,
      file,
      state: 'reading',
      choices: {},
    }))
    if (inputRef.current) inputRef.current.value = ''
    setPending((list) => [...list, ...added])
    for (const p of added) await read(p.key, p.file)
  }

  const choose = (p: Pending, memberId: string, value: string) => {
    const choices = { ...p.choices, [memberId]: value }
    patch(p.key, { state: 'reading', choices })
    read(p.key, p.file, choices)
  }

  const save = async (p: Pending): Promise<boolean> => {
    patch(p.key, { state: 'saving' })
    const body = new FormData()
    body.append('file', p.file)
    body.append('links', JSON.stringify(linksFrom(p.choices)))
    try {
      const res = await callApi<{ id: string }>(API, { method: 'POST', body })
      if (!res.ok) {
        patch(p.key, { state: 'ready' })
        toast.error(`${p.file.name}: ${errorText(res.body, 'Saving failed.')}`)
        return false
      }
      setPending((list) => list.filter((x) => x.key !== p.key))
      return true
    } catch (e) {
      // Saved or not cannot be known if the answer was swapped; the list below tells.
      patch(p.key, { state: 'ready' })
      toast.error(`${p.file.name}: ${messageOf(e, NO_ANSWER)} Check the saved files below before trying again.`)
      return false
    }
  }

  const ready = pending.filter(isComplete)

  const saveAll = async () => {
    setSavingAll(true)
    let saved = 0
    for (const p of ready) if (await save(p)) saved++
    setSavingAll(false)
    if (saved) toast.success(`${saved} ${saved === 1 ? 'file' : 'files'} saved`)
    load()
  }

  const remove = async (s: StatementRow) => {
    const what = `${payerName(s.payer)} ${showDay(s.statementDate)}, ${formatCurrency(s.netPaid)}`
    if (!window.confirm(`Remove ${what}? Its hours will stop counting as paid. You can upload the file again later.`)) return
    try {
      const res = await callApi(`${API}/${s.id}`, { method: 'DELETE' })
      if (!res.ok) {
        toast.error(errorText(res.body, 'It could not be removed.'))
        return
      }
    } catch (e) {
      toast.error(messageOf(e, 'It could not be removed.'))
      load()
      return
    }
    toast.success('Removed')
    if (open === s.id) setOpen(null)
    load()
  }

  return (
    <div className="space-y-6">
      <div className="bg-[#fff] shadow rounded-md p-6 text-gray-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="text-sm text-gray-600 max-w-2xl">
            <div className="font-semibold text-gray-900 mb-1">Upload PDFs (you can pick several at once)</div>
            <div>
              <b>Medicaid:</b> the remittance statement downloaded from eMedNY. <b>MVP:</b> a claim&apos;s Claim Details page
              from the provider portal, printed to PDF. A scanned Medicaid statement works too, with every page of it in the scan;
              reading one takes a minute or two.
            </div>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            aria-label="Choose PDF files"
            onChange={(e) => addFiles(e.target.files)}
          />
          <button
            onClick={() => inputRef.current?.click()}
            className="px-4 py-2 bg-primary-600 text-white rounded-md hover:bg-primary-700 flex items-center space-x-2"
          >
            <Upload className="w-4 h-4" />
            <span>Choose files</span>
          </button>
        </div>
      </div>

      {pending.length > 0 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="text-lg font-semibold">Check before saving</div>
            {ready.length > 0 && (
              <button
                onClick={saveAll}
                disabled={savingAll}
                className="px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 disabled:opacity-60"
              >
                {savingAll ? 'Saving…' : ready.length === 1 ? 'Save' : `Save all ${ready.length}`}
              </button>
            )}
          </div>
          {pending.map((p) => (
            <div key={p.key} className="bg-[#fff] shadow rounded-md text-gray-900">
              <div className="flex items-start justify-between p-4 border-b border-gray-200">
                <div>
                  <div className="font-medium">{p.file.name}</div>
                  {p.review && <Headline review={p.review} />}
                  {p.review?.scanned && !p.review.savedId && (
                    <div className="mt-1 text-sm text-blue-800">
                      Read from a scan. The lines add up to the total printed on it, but compare the dates with the paper
                      before saving.
                    </div>
                  )}
                  {p.review?.savedId && (
                    <div className="mt-1 text-sm text-amber-700">Already saved, so there is nothing to do.</div>
                  )}
                </div>
                <div className="flex items-center space-x-3">
                  {(p.state === 'reading' || p.state === 'saving') && (
                    <span className="flex items-center text-sm text-gray-500">
                      <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                      {p.state === 'saving' ? 'Saving' : 'Reading'}
                    </span>
                  )}
                  <button
                    onClick={() => setPending((list) => list.filter((x) => x.key !== p.key))}
                    disabled={p.state === 'saving'}
                    className="text-gray-400 hover:text-gray-700"
                    aria-label={`Leave out ${p.file.name}`}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>
              {p.state === 'error' && (
                <div className="p-4 text-sm text-red-700 flex items-start">
                  <AlertTriangle className="w-4 h-4 mr-2 mt-0.5 shrink-0" />
                  {p.error}
                </div>
              )}
              {p.review && p.state !== 'error' && !p.review.savedId && (
                <ReviewTable
                  review={p.review}
                  choices={p.choices}
                  disabled={p.state !== 'ready'}
                  onChoose={(memberId, value) => choose(p, memberId, value)}
                />
              )}
            </div>
          ))}
        </div>
      )}

      <div className="bg-[#fff] shadow rounded-md overflow-x-auto text-gray-900">
        {loadError ? (
          <div className="p-6 text-sm text-red-700">
            {loadError}{' '}
            <button onClick={load} className="underline">
              Try again
            </button>
          </div>
        ) : !statements ? (
          <div className="p-6 text-sm text-gray-500">Loading…</div>
        ) : statements.length === 0 ? (
          <div className="p-6 text-sm text-gray-500">No files saved yet.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr>
                <th className="px-4 py-2">Paid on</th>
                <th className="px-4 py-2">Insurance</th>
                <th className="px-4 py-2">Children</th>
                <th className="px-4 py-2">Service days</th>
                <th className="px-4 py-2 text-right">Paid</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {statements.map((s) => (
                <Fragment key={s.id}>
                  <tr className="hover:bg-gray-50">
                    <td className="px-4 py-2 whitespace-nowrap">
                      <button
                        onClick={() => setOpen(open === s.id ? null : s.id)}
                        aria-expanded={open === s.id}
                        className="flex items-center font-medium"
                      >
                        {open === s.id ? <ChevronDown className="w-4 h-4 mr-1" /> : <ChevronRight className="w-4 h-4 mr-1" />}
                        {showDay(s.statementDate)}
                      </button>
                    </td>
                    <td className="px-4 py-2">
                      {payerName(s.payer)} <span className="text-gray-400">{s.documentNo}</span>
                    </td>
                    <td className="px-4 py-2">{s.childName ?? s.childCount}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {showDay(s.from)} – {showDay(s.to)}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {formatCurrency(s.netPaid)}
                      {s.deniedCount > 0 && <div className="text-xs text-red-700">{s.deniedCount} denied</div>}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {s.canRemove && (
                        <button
                          onClick={() => remove(s)}
                          className="text-gray-400 hover:text-red-600"
                          aria-label={`Remove ${payerName(s.payer)} ${showDay(s.statementDate)}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                  {open === s.id && (
                    <tr>
                      <td colSpan={6} className="bg-gray-50">
                        <SavedReview id={s.id} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function Headline({ review }: { review: Review }) {
  return (
    <div className="text-sm text-gray-600">
      {payerName(review.payer)} · {showDay(review.statementDate)} · <b>{formatCurrency(review.netPaid)}</b> ·{' '}
      {review.lineCount} {review.lineCount === 1 ? 'line' : 'lines'}
    </div>
  )
}

function SavedReview({ id }: { id: string }) {
  const [review, setReview] = useState<Review | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let gone = false
    callApi<Review>(`${API}/${id}`)
      .then((res) => {
        if (!res.ok) throw new Error(errorText(res.body, 'This file could not be opened.'))
        if (!gone) setReview(res.body)
      })
      .catch((e) => !gone && setError(messageOf(e, 'This file could not be opened.')))
    return () => {
      gone = true
    }
  }, [id])
  if (error) return <div className="p-4 text-sm text-red-700">{error}</div>
  if (!review) return <div className="p-4 text-sm text-gray-500">Loading…</div>
  return <ReviewTable review={review} />
}

function ReviewTable({
  review,
  choices,
  disabled,
  onChoose,
}: {
  review: Review
  choices?: Choices
  disabled?: boolean
  onChoose?: (memberId: string, value: string) => void
}) {
  const nameOf = new Map(review.clients.map((c) => [c.id, c.name]))
  return (
    <div className="divide-y divide-gray-200">
      {review.children.map((child) => {
        const choice = choices?.[child.memberId]
        const guessed = child.link === 'suggested' && !!choice
        return (
          <div key={child.memberId} className="p-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <div className="w-44">
                <div className="font-medium">{child.memberName}</div>
                <div className="text-xs text-gray-400">ID {child.memberId}</div>
              </div>
              <div className="w-64">
                {onChoose ? (
                  <>
                    <select
                      value={choice ?? ''}
                      disabled={disabled}
                      onChange={(e) => onChoose(child.memberId, e.target.value)}
                      aria-label={`Child for ${child.memberName} ${child.memberId}`}
                      className={`w-full px-2 py-1.5 border rounded-md bg-white text-gray-900 ${
                        choice ? 'border-gray-300' : 'border-red-400'
                      }`}
                    >
                      <option value="">Choose the child…</option>
                      {review.clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.active ? '' : ' (inactive)'}
                        </option>
                      ))}
                      <option value={NOT_HERE}>Not in this app</option>
                    </select>
                    {guessed && (
                      <div className="text-xs text-amber-700 mt-1">First time: please check this is the right child.</div>
                    )}
                  </>
                ) : (
                  <span>{child.clientId ? nameOf.get(child.clientId) ?? 'Deleted child' : 'Not in this app'}</span>
                )}
              </div>
              <div className="w-40">
                <Units units={child.units} />
              </div>
              <div className="w-24 text-right font-medium">{formatCurrency(child.paid)}</div>
              <MatchNote child={child} />
            </div>
            {child.clientId && <Differences days={child.days} />}
          </div>
        )
      })}
    </div>
  )
}

function MatchNote({ child }: { child: ReviewChild }) {
  if (!child.clientId || child.totalDays === 0) return null
  const all = child.matchedDays === child.totalDays
  return (
    <div className={`flex items-center ${all ? 'text-green-700' : 'text-amber-700'}`}>
      {all ? <CheckCircle2 className="w-4 h-4 mr-1" /> : <AlertTriangle className="w-4 h-4 mr-1" />}
      {all
        ? `All ${child.totalDays} match the timesheets`
        : `${child.matchedDays} of ${child.totalDays} match the timesheets`}
    </div>
  )
}

/** Only the days that need a look; matching days stay out of the way. */
function Differences({ days }: { days: DayResult[] }) {
  const rows = days.filter((d) => d.status !== 'match')
  if (rows.length === 0) return null
  return (
    <div className="overflow-x-auto">
      <table className="mt-3 text-sm w-full max-w-4xl">
        <thead className="text-left text-xs uppercase text-gray-500">
          <tr>
            <th className="py-1 pr-4">Day</th>
            <th className="py-1 pr-4">Service</th>
            <th className="py-1 pr-4">Timesheet</th>
            <th className="py-1 pr-4">Paid</th>
            <th className="py-1" />
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={`${d.day}-${d.code}`} className="border-t border-gray-100">
              <td className="py-1 pr-4 whitespace-nowrap">{showDay(d.day)}</td>
              <td className="py-1 pr-4">{service(d.code)}</td>
              <td className="py-1 pr-4 whitespace-nowrap">
                <Units units={d.timesheetUnits} />
              </td>
              <td className="py-1 pr-4 whitespace-nowrap">
                <Units units={d.paidUnits} />
              </td>
              <td className="py-1">
                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS[d.status].className}`}>
                  {STATUS[d.status].label}
                </span>
                {d.deniedReason && <span className="ml-2 text-xs text-gray-500">Reason: {d.deniedReason}</span>}
                {d.status === 'date_differs' && d.pairedDay && (
                  <span className="ml-2 text-xs text-gray-600">
                    {d.paidUnits > d.timesheetUnits
                      ? `Probably the timesheet on ${showDay(d.pairedDay)}`
                      : `Probably paid under ${showDay(d.pairedDay)}`}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ── Paid and not paid, per child ── */

interface OverviewData {
  children: { clientId: string; name: string; days: DayResult[] }[]
}

function Overview() {
  const [range, setRange] = useState(() => {
    const now = new Date()
    return { from: localDay(new Date(now.getFullYear(), now.getMonth() - 2, 1)), to: localDay(now) }
  })
  const [data, setData] = useState<OverviewData | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)

  const download = async () => {
    setDownloading(true)
    try {
      let res: Response
      try {
        res = await fetch(`${API}/overview/report?from=${range.from}&to=${range.to}`, { cache: 'no-store' })
      } catch {
        throw new Error(NO_ANSWER)
      }
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('spreadsheet')) {
        const answer = await readReply<{ error?: string }>(res)
        throw new Error(errorText(answer.body, 'The report could not be made.'))
      }
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `insurance-not-paid-${range.from}-to-${range.to}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (e) {
      toast.error(messageOf(e, 'The report could not be made.'))
    } finally {
      setDownloading(false)
    }
  }

  useEffect(() => {
    let gone = false
    setError('')
    setData(null)
    callApi<OverviewData>(`${API}/overview?from=${range.from}&to=${range.to}`)
      .then((res) => {
        if (!res.ok) throw new Error(errorText(res.body, 'This could not be loaded.'))
        if (!gone) setData(res.body)
      })
      .catch((e) => !gone && setError(messageOf(e, 'This could not be loaded.')))
    return () => {
      gone = true
    }
  }, [range])

  return (
    <div className="bg-[#fff] shadow rounded-md text-gray-900">
      <div className="p-4 flex flex-wrap items-end gap-4 border-b border-gray-200">
        {(['from', 'to'] as const).map((k) => (
          <label key={k} className="text-sm text-gray-600">
            {k === 'from' ? 'Service days from' : 'to'}
            <input
              type="date"
              value={range[k]}
              onChange={(e) => e.target.value && setRange({ ...range, [k]: e.target.value })}
              className="block mt-1 px-3 py-2 border border-gray-300 rounded-md text-gray-900"
            />
          </label>
        ))}
        <div className="text-sm text-gray-500 max-w-xl">
          &quot;Not paid&quot; means no uploaded file shows a payment for those hours. If a file is missing here, its days show
          as not paid. &quot;Date differs&quot; means a payment is on a date up to 3 days away from a timesheet with
          exactly those hours: probably the same session, with a date entered differently.
        </div>
        <button
          onClick={download}
          disabled={downloading}
          className="ml-auto px-4 py-2 bg-primary-600 text-white rounded-md hover:bg-primary-700 disabled:opacity-60 flex items-center text-sm"
        >
          {downloading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
          Download report
        </button>
      </div>
      {error ? (
        <div className="p-6 text-sm text-red-700">{error}</div>
      ) : !data ? (
        <div className="p-6 text-sm text-gray-500">Loading…</div>
      ) : data.children.length === 0 ? (
        <div className="p-6 text-sm text-gray-500">Nothing to show until a file is saved.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr>
                <th className="px-4 py-2">Child</th>
                <th className="px-4 py-2">Service</th>
                <th className="px-4 py-2">Timesheets</th>
                <th className="px-4 py-2">Paid</th>
                <th className="px-4 py-2">Not paid</th>
                <th className="px-4 py-2 text-right">Amount paid</th>
              </tr>
            </thead>
            <tbody>
              {data.children.map((child) => {
                const codes = Array.from(new Set(child.days.map((d) => d.code))).sort()
                return (
                  <Fragment key={child.clientId}>
                    {codes.length === 0 && (
                      <tr className="border-t border-gray-200">
                        <td className="px-4 py-2 font-medium">{child.name}</td>
                        <td className="px-4 py-2 text-gray-500" colSpan={5}>
                          No timesheets or payments in these dates
                        </td>
                      </tr>
                    )}
                    {codes.map((code, i) => {
                      const days = child.days.filter((d) => d.code === code)
                      const sum = (f: (d: DayResult) => number) => days.reduce((n, d) => n + f(d), 0)
                      const unpaid = sum(unpaidUnits)
                      return (
                        <tr key={code} className={i === 0 ? 'border-t border-gray-200' : ''}>
                          <td className="px-4 py-2 font-medium whitespace-nowrap">
                            {i === 0 && (
                              <button
                                onClick={() => setOpen(open === child.clientId ? null : child.clientId)}
                                aria-expanded={open === child.clientId}
                                className="flex items-center"
                              >
                                {open === child.clientId ? (
                                  <ChevronDown className="w-4 h-4 mr-1" />
                                ) : (
                                  <ChevronRight className="w-4 h-4 mr-1" />
                                )}
                                {child.name}
                              </button>
                            )}
                          </td>
                          <td className="px-4 py-2">{service(code)}</td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            <Units units={sum((d) => d.timesheetUnits)} />
                          </td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            <Units units={sum((d) => d.paidUnits)} />
                          </td>
                          <td className={`px-4 py-2 whitespace-nowrap ${unpaid > 0 ? 'text-red-700 font-medium' : ''}`}>
                            <Units units={unpaid} />
                          </td>
                          <td className="px-4 py-2 text-right">{formatCurrency(sum((d) => d.paidAmount))}</td>
                        </tr>
                      )
                    })}
                    {open === child.clientId && (
                      <tr>
                        <td colSpan={6} className="px-4 pb-4 bg-gray-50">
                          {child.days.every((d) => d.status === 'match') ? (
                            <div className="pt-3 text-green-700">Every day was paid and matches the timesheets.</div>
                          ) : (
                            <Differences days={child.days} />
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
