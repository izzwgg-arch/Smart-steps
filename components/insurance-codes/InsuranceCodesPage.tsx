'use client'

import { useEffect, useMemo, useState } from 'react'
import { Plus, Search, Trash2, Edit } from 'lucide-react'
import toast from 'react-hot-toast'
import { format } from 'date-fns'
import {
  APPLIES_TO_OPTIONS,
  SERVICE_TYPE_OPTIONS,
  formatServiceType,
} from '@/lib/insuranceCodes/constants'
import { parseDateOnlyToLocal } from '@/lib/insuranceCodes/dateOnly'

interface ClientOption {
  id: string
  name: string
  insuranceId?: string | null
  insurance?: {
    id: string
    name: string
  }
}

interface InsuranceOption {
  id: string
  name: string
  regularUnitMinutes?: number | null
  bcbaUnitMinutes?: number | null
}

type AmountMode = 'units' | 'hours'

// Mirrors getAuthUnitMinutes in lib/insuranceCodes/calcUsage.ts so the form's
// hours <-> units conversion matches what the usage numbers are computed with.
const unitMinutesFor = (insurance: InsuranceOption | undefined, appliesTo: string) => {
  if (appliesTo === 'BCBA') {
    return insurance?.bcbaUnitMinutes || insurance?.regularUnitMinutes || 15
  }
  return insurance?.regularUnitMinutes || insurance?.bcbaUnitMinutes || 15
}

const unitsToHours = (units: number, unitMinutes: number) => (units * unitMinutes) / 60

const formatHours = (hours: number) => {
  const rounded = Math.round(hours * 100) / 100
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(2)} hrs`
}

const formatUnits = (units: number) => {
  const rounded = Math.round(units * 100) / 100
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(2)} units`
}

const daysBetween = (fromDateOnly: string, toDateOnly: string) =>
  Math.round(
    (parseDateOnlyToLocal(toDateOnly).getTime() - parseDateOnlyToLocal(fromDateOnly).getTime()) / 86_400_000
  )

interface AuthStatus {
  label: string
  className: string
}

const LOW_BALANCE_FRACTION = 0.2
const EXPIRING_SOON_DAYS = 14

const getAuthStatus = (auth: Authorization, today: string): AuthStatus => {
  const authorized = auth.authorizedUnits
  const used = auth.usedUnitsAuthRange || 0
  const remaining = authorized - used
  const unitMinutes = auth.unitMinutes || 15

  if (!auth.isActive) return { label: 'Inactive', className: 'bg-gray-100 text-gray-600' }
  if (auth.endDate < today) {
    return remaining < 0
      ? { label: `Expired · over by ${formatHours(unitsToHours(-remaining, unitMinutes))}`, className: 'bg-red-100 text-red-800' }
      : { label: 'Expired', className: 'bg-gray-100 text-gray-600' }
  }
  if (remaining < 0) {
    return { label: `Over by ${formatHours(unitsToHours(-remaining, unitMinutes))}`, className: 'bg-red-100 text-red-800' }
  }
  if (remaining === 0) return { label: 'Used up', className: 'bg-red-100 text-red-800' }
  if (auth.startDate > today) return { label: 'Not started', className: 'bg-blue-100 text-blue-800' }
  if (remaining / authorized < LOW_BALANCE_FRACTION) {
    return { label: 'Running low', className: 'bg-amber-100 text-amber-800' }
  }
  const daysLeft = daysBetween(today, auth.endDate)
  if (daysLeft <= EXPIRING_SOON_DAYS) {
    return {
      label: daysLeft === 0 ? 'Ends today' : `Ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      className: 'bg-amber-100 text-amber-800',
    }
  }
  if (auth.hasOverlap) return { label: 'Overlap Warning', className: 'bg-amber-100 text-amber-800' }
  return { label: 'Active', className: 'bg-green-100 text-green-800' }
}

interface Authorization {
  id: string
  clientId: string
  insuranceId: string
  cptCode: string
  codeName: string
  serviceType: string
  appliesTo: string
  startDate: string
  endDate: string
  authorizedUnits: number
  notes?: string | null
  isActive: boolean
  client: { id: string; name: string }
  insurance: { id: string; name: string }
  usedUnitsAuthRange?: number
  remainingUnitsAuthRange?: number
  usedUnitsWeek?: number
  usedUnitsMonth?: number
  unitMinutes?: number
  hasOverlap?: boolean
}

interface AnalyticsSummary {
  totalAuthorized: number
  totalUsedWeek: number
  totalUsedMonth: number
  totalRemaining: number
  totalRemainingHours: number
}

interface AuthorizationFormState {
  clientId: string
  insuranceId: string
  cptCode: string
  codeName: string
  serviceType: string
  appliesTo: string
  startDate: string
  endDate: string
  authorizedUnits: string
  notes: string
  isActive: boolean
}

interface InsuranceCodesPageProps {
  /** When set, the page is embedded on a client's page: locked to this client. */
  fixedClientId?: string
}

export function InsuranceCodesPage({ fixedClientId }: InsuranceCodesPageProps = {}) {
  const [authorizations, setAuthorizations] = useState<Authorization[]>([])
  const [clients, setClients] = useState<ClientOption[]>([])
  const [insurances, setInsurances] = useState<InsuranceOption[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<Authorization | null>(null)
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null)
  const [serviceTypeSummary, setServiceTypeSummary] = useState<Record<string, { used: number; remaining: number }>>({})
  const [serviceTypeBreakdown, setServiceTypeBreakdown] = useState<Record<string, any>>({})
  const [selectedClientId, setSelectedClientId] = useState<string>(fixedClientId || '')
  const [selectedInsuranceId, setSelectedInsuranceId] = useState<string>('')
  const [showFullCpt, setShowFullCpt] = useState(false)
  const [amountMode, setAmountMode] = useState<AmountMode>('hours')
  const [authorizedHours, setAuthorizedHours] = useState('')
  const today = format(new Date(), 'yyyy-MM-dd')

  const [form, setForm] = useState<AuthorizationFormState>({
    clientId: '',
    insuranceId: '',
    cptCode: '',
    codeName: '',
    serviceType: SERVICE_TYPE_OPTIONS[0].value,
    appliesTo: APPLIES_TO_OPTIONS[0].value,
    startDate: '',
    endDate: '',
    authorizedUnits: '',
    notes: '',
    isActive: true,
  })

  const filteredInsurances = useMemo(() => {
    if (!selectedClientId) return insurances
    const client = clients.find((item) => item.id === selectedClientId)
    if (client?.insurance) {
      return insurances.filter((insurance) => insurance.id === client.insurance!.id)
    }
    return insurances
  }, [clients, insurances, selectedClientId])

  const fetchAnalytics = async (clientId?: string, insuranceId?: string, searchValue?: string) => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (clientId) params.set('clientId', clientId)
      if (insuranceId) params.set('insuranceId', insuranceId)
      if (searchValue) params.set('search', searchValue)
      const res = await fetch(`/api/admin/insurance-codes/analytics?${params.toString()}`)
      if (res.ok) {
        const data = await res.json()
        setAuthorizations(data.items || [])
        setSummary(data.summary)
        setServiceTypeSummary(data.serviceTypeSummary || {})
        setServiceTypeBreakdown(data.serviceTypeBreakdown || {})
      } else {
        toast.error('Failed to load insurance code analytics')
      }
    } catch (error) {
      toast.error('Failed to load insurance code analytics')
    } finally {
      setLoading(false)
    }
  }

  const fetchClients = async () => {
    const res = await fetch('/api/clients')
    if (res.ok) {
      const data = await res.json()
      setClients(data)
    }
  }

  const fetchInsurances = async () => {
    const res = await fetch('/api/insurance')
    if (res.ok) {
      const data = await res.json()
      setInsurances(data)
    }
  }


  useEffect(() => {
    fetchAnalytics(fixedClientId)
    fetchClients()
    fetchInsurances()
  }, [])

  const handleSearch = (value: string) => {
    setSearch(value)
  }

  const fixedClient = fixedClientId ? clients.find((item) => item.id === fixedClientId) : undefined

  const formUnitMinutes = unitMinutesFor(
    insurances.find((item) => item.id === form.insuranceId),
    form.appliesTo
  )

  // Hours typed into the form, converted to the whole units the record stores.
  const unitsFromHours = (hoursText: string, unitMinutes: number) => {
    const hours = Number(hoursText)
    if (!hoursText || !Number.isFinite(hours)) return NaN
    return Math.round((hours * 60) / unitMinutes)
  }

  const resetForm = () => {
    setForm({
      clientId: fixedClientId || '',
      insuranceId: fixedClient?.insuranceId || '',
      cptCode: '',
      codeName: '',
      serviceType: SERVICE_TYPE_OPTIONS[0].value,
      appliesTo: APPLIES_TO_OPTIONS[0].value,
      startDate: '',
      endDate: '',
      authorizedUnits: '',
      notes: '',
      isActive: true,
    })
    setShowFullCpt(false)
    setAuthorizedHours('')
    setEditing(null)
  }

  const openNewForm = () => {
    resetForm()
    setShowForm(true)
  }

  const openEditForm = (auth: Authorization) => {
    setEditing(auth)
    setForm({
      clientId: auth.clientId,
      insuranceId: auth.insuranceId,
      cptCode: auth.cptCode.startsWith('971') && auth.cptCode.length === 5 ? auth.cptCode.slice(3) : auth.cptCode,
      codeName: auth.codeName,
      serviceType: auth.serviceType,
      appliesTo: auth.appliesTo,
      startDate: auth.startDate,
      endDate: auth.endDate,
      authorizedUnits: String(auth.authorizedUnits),
      notes: auth.notes || '',
      isActive: auth.isActive,
    })
    setAuthorizedHours(
      String(Math.round(unitsToHours(auth.authorizedUnits, auth.unitMinutes || 15) * 100) / 100)
    )
    const shouldShowFull = !(auth.cptCode.startsWith('971') && auth.cptCode.length === 5)
    if (shouldShowFull) {
      console.warn('[INSURANCE_CODES] Unexpected CPT code format:', auth.cptCode)
    }
    setShowFullCpt(shouldShowFull)
    setShowForm(true)
  }

  const handleSave = async () => {
    if (!form.clientId || !form.insuranceId || !form.cptCode || !form.codeName) {
      toast.error('Please fill out all required fields')
      return
    }
    if (!form.startDate || !form.endDate) {
      toast.error('Please provide a valid date range')
      return
    }

    if (!showFullCpt && !/^\d{2}$/.test(form.cptCode)) {
      toast.error('CPT code must be 2 digits')
      return
    }

    const authorizedUnits =
      amountMode === 'hours'
        ? unitsFromHours(authorizedHours, formUnitMinutes)
        : Number(form.authorizedUnits)

    const payload = {
      ...form,
      cptCode: showFullCpt && editing ? editing.cptCode : `971${form.cptCode}`,
      authorizedUnits,
    }

    if (!Number.isFinite(payload.authorizedUnits) || payload.authorizedUnits <= 0) {
      toast.error(
        amountMode === 'hours'
          ? 'Authorized hours must be a positive number'
          : 'Authorized units must be a positive number'
      )
      return
    }
    if (amountMode === 'units' && !Number.isInteger(payload.authorizedUnits)) {
      toast.error('Authorized units must be a whole number')
      return
    }

    try {
      const res = await fetch(
        editing ? `/api/admin/insurance-codes/${editing.id}` : '/api/admin/insurance-codes',
        {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      )

      if (res.ok) {
        toast.success(editing ? 'Authorization updated' : 'Authorization created')
        setShowForm(false)
        resetForm()
        fetchAnalytics(selectedClientId || undefined, selectedInsuranceId || undefined, search)
      } else {
        const data = await res.json()
        toast.error(data.error || 'Failed to save authorization')
      }
    } catch (error) {
      toast.error('Failed to save authorization')
    }
  }

  const handleDelete = async (auth: Authorization) => {
    if (!confirm('Mark this authorization as inactive?')) return
    try {
      const res = await fetch(`/api/admin/insurance-codes/${auth.id}`, { method: 'DELETE' })
      if (res.ok) {
        toast.success('Authorization updated')
        fetchAnalytics(selectedClientId || undefined, selectedInsuranceId || undefined, search)
      } else {
        toast.error('Failed to update authorization')
      }
    } catch (error) {
      toast.error('Failed to update authorization')
    }
  }

  const handleClientSelect = (clientId: string) => {
    setSelectedClientId(clientId)
    const client = clients.find((item) => item.id === clientId)
    if (client?.insuranceId) {
      setSelectedInsuranceId(client.insuranceId)
      fetchAnalytics(clientId || undefined, client.insuranceId || undefined, search)
      return
    }
    setSelectedInsuranceId('')
    fetchAnalytics(clientId || undefined, undefined, search)
  }

  const handleInsuranceSelect = (insuranceId: string) => {
    setSelectedInsuranceId(insuranceId)
    fetchAnalytics(selectedClientId || undefined, insuranceId || undefined, search)
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchAnalytics(selectedClientId || undefined, selectedInsuranceId || undefined, search)
    }, 300)

    return () => clearTimeout(timer)
  }, [search])

  const amountHint = (() => {
    const perUnit = `1 unit = ${formUnitMinutes} minutes for this insurance`
    if (amountMode === 'hours') {
      const units = unitsFromHours(authorizedHours, formUnitMinutes)
      if (!Number.isFinite(units) || units <= 0) return perUnit
      const exact = (Number(authorizedHours) * 60) / formUnitMinutes
      const rounded = Math.abs(exact - units) > 1e-9 ? ' (rounded to a whole unit)' : ''
      return `= ${units} units at ${formUnitMinutes} min each${rounded}`
    }
    const units = Number(form.authorizedUnits)
    if (!form.authorizedUnits || !Number.isFinite(units) || units <= 0) return perUnit
    return `= ${formatHours(unitsToHours(units, formUnitMinutes))} at ${formUnitMinutes} min per unit`
  })()

  const hoursSummary = useMemo(() => {
    const totals = { authorized: 0, usedUnits: 0, usedAuthRange: 0, remaining: 0, usedWeek: 0, usedMonth: 0 }
    for (const auth of authorizations) {
      if (!auth.isActive) continue
      const unitMinutes = auth.unitMinutes || 15
      const used = auth.usedUnitsAuthRange || 0
      totals.usedUnits += used
      totals.authorized += unitsToHours(auth.authorizedUnits, unitMinutes)
      totals.usedAuthRange += unitsToHours(used, unitMinutes)
      totals.remaining += unitsToHours(Math.max(0, auth.authorizedUnits - used), unitMinutes)
      totals.usedWeek += unitsToHours(auth.usedUnitsWeek || 0, unitMinutes)
      totals.usedMonth += unitsToHours(auth.usedUnitsMonth || 0, unitMinutes)
    }
    return totals
  }, [authorizations])

  const needsAttention = useMemo(
    () =>
      authorizations.filter((auth) => {
        if (!auth.isActive || auth.endDate < today) return false
        const remaining = auth.authorizedUnits - (auth.usedUnitsAuthRange || 0)
        return remaining <= 0 || remaining / auth.authorizedUnits < LOW_BALANCE_FRACTION
      }).length,
    [authorizations, today]
  )

  if (loading) {
    return <div className="text-center py-12">Loading authorizations...</div>
  }

  return (
    <div className={fixedClientId ? '' : 'px-4 py-6 sm:px-0'}>
      <div className="flex justify-between items-center mb-6">
        <div>
          {fixedClientId ? (
            <h2 className="text-xl font-semibold text-gray-900">Authorization periods</h2>
          ) : (
            <h1 className="text-3xl font-bold text-gray-900">Insurance Codes</h1>
          )}
        </div>
        <button
          onClick={openNewForm}
          className="px-4 py-2 bg-primary-600 text-white rounded-md hover:bg-primary-700 flex items-center space-x-2"
        >
          <Plus className="w-4 h-4" />
          <span>{fixedClientId ? 'Add Authorization' : 'Add New Code'}</span>
        </button>
      </div>

      <div className="mb-6">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
          <input
            type="text"
            placeholder="Search by client, insurance, code, service type..."
            className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:ring-primary-500 focus:border-primary-500"
            value={search}
            onChange={(e) => handleSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="bg-white shadow rounded-lg p-4 mb-6">
        <div className={`grid grid-cols-1 ${fixedClientId ? '' : 'md:grid-cols-2'} gap-4 mb-4`}>
          {!fixedClientId && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Client</label>
            <select
              value={selectedClientId}
              onChange={(e) => handleClientSelect(e.target.value)}
              className="w-full border border-gray-300 rounded-md px-3 py-2"
            >
              <option value="">All Clients</option>
              {clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </select>
          </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Insurance</label>
            <select
              value={selectedInsuranceId}
              onChange={(e) => handleInsuranceSelect(e.target.value)}
              className="w-full border border-gray-300 rounded-md px-3 py-2"
            >
              <option value="">All Insurance</option>
              {filteredInsurances.map((insurance) => (
                <option key={insurance.id} value={insurance.id}>
                  {insurance.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {summary ? (
          <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-4">
            <div className="p-4 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Authorized</div>
              <div className="text-2xl font-semibold">{formatHours(hoursSummary.authorized)}</div>
              <div className="text-xs text-gray-500">{formatUnits(summary.totalAuthorized)}</div>
            </div>
            <div className="p-4 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Used (auth period)</div>
              <div className="text-2xl font-semibold">{formatHours(hoursSummary.usedAuthRange)}</div>
              <div className="text-xs text-gray-500">{formatUnits(hoursSummary.usedUnits)}</div>
            </div>
            <div className="p-4 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Remaining</div>
              <div className="text-2xl font-semibold">{formatHours(hoursSummary.remaining)}</div>
              <div className="text-xs text-gray-500">{formatUnits(summary.totalRemaining)}</div>
            </div>
            <div className="p-4 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Used this week</div>
              <div className="text-2xl font-semibold">{formatHours(hoursSummary.usedWeek)}</div>
              <div className="text-xs text-gray-500">{formatUnits(summary.totalUsedWeek)}</div>
            </div>
            <div className="p-4 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Used this month</div>
              <div className="text-2xl font-semibold">{formatHours(hoursSummary.usedMonth)}</div>
              <div className="text-xs text-gray-500">{formatUnits(summary.totalUsedMonth)}</div>
            </div>
          </div>
          {needsAttention > 0 && (
            <div className="mb-4 px-4 py-3 rounded-md bg-amber-50 border border-amber-200 text-sm text-amber-900">
              {needsAttention} active authorization{needsAttention === 1 ? ' is' : 's are'} used up or have less
              than {Math.round(LOW_BALANCE_FRACTION * 100)}% of hours left.
            </div>
          )}
          </>
        ) : (
          <div className="text-sm text-gray-500">Select a client to view usage analytics.</div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {SERVICE_TYPE_OPTIONS.map((option) => {
            const item = serviceTypeSummary[option.value]
            const breakdown = serviceTypeBreakdown[option.value]
            return (
              <div key={option.value} className="p-3 border border-gray-200 rounded-md">
                <div className="text-sm font-medium text-gray-700">{option.label}</div>
                <div className="text-sm text-gray-500">
                  Units Used: {item?.used?.toFixed(2) || '0.00'} | Units Remaining: {item?.remaining?.toFixed(2) || '0.00'}
                </div>
                <div className="text-xs text-gray-500">
                  Week Hours Used: {breakdown?.hoursUsedWeek?.toFixed(2) || '0.00'} | Week Hours Remaining: {breakdown?.hoursRemainingWeek?.toFixed(2) || '0.00'}
                </div>
                <div className="text-xs text-gray-500">
                  Month Hours Used: {breakdown?.hoursUsedMonth?.toFixed(2) || '0.00'} | Month Hours Remaining: {breakdown?.hoursRemainingMonth?.toFixed(2) || '0.00'}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {showForm && (
        <div className="bg-white shadow rounded-lg p-6 mb-6">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-xl font-semibold">{editing ? 'Edit Authorization' : 'Add New Authorization'}</h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false)
                resetForm()
              }}
              className="text-gray-500 hover:text-gray-700"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Client</label>
              <select
                value={form.clientId}
                onChange={(e) => {
                  const client = clients.find((item) => item.id === e.target.value)
                  setForm({
                    ...form,
                    clientId: e.target.value,
                    insuranceId: form.insuranceId || client?.insuranceId || '',
                  })
                }}
                className="w-full border border-gray-300 rounded-md px-3 py-2 disabled:bg-gray-100"
                disabled={!!fixedClientId}
              >
                <option value="">Select client</option>
                {clients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Insurance</label>
              <select
                value={form.insuranceId}
                onChange={(e) => setForm({ ...form, insuranceId: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              >
                <option value="">Select insurance</option>
                {insurances.map((insurance) => (
                  <option key={insurance.id} value={insurance.id}>
                    {insurance.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">CPT Code (last 2 digits)</label>
              <input
                type="text"
                value={form.cptCode}
                onChange={(e) => setForm({ ...form, cptCode: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
                disabled={showFullCpt}
              />
              <div className="text-xs text-gray-500 mt-1">
                {showFullCpt
                  ? 'Full CPT code stored. Edit disabled for this record.'
                  : 'All ABA codes start with 971 — enter only the last 2 digits (e.g., 53)'}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Code Name</label>
              <input
                type="text"
                value={form.codeName}
                onChange={(e) => setForm({ ...form, codeName: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Service Type</label>
              <select
                value={form.serviceType}
                onChange={(e) => setForm({ ...form, serviceType: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              >
                {SERVICE_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Applies To</label>
              <select
                value={form.appliesTo}
                onChange={(e) => setForm({ ...form, appliesTo: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              >
                {APPLIES_TO_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Start Date</label>
              <input
                type="date"
                value={form.startDate}
                onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">End Date</label>
              <input
                type="date"
                value={form.endDate}
                onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-gray-700">
                  Authorized {amountMode === 'hours' ? 'Hours' : 'Units'}
                </label>
                <div className="inline-flex rounded-md border border-gray-300 overflow-hidden text-xs">
                  {(['hours', 'units'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        if (mode === amountMode) return
                        // Carry the current amount across so switching never loses it.
                        if (mode === 'units') {
                          const units = unitsFromHours(authorizedHours, formUnitMinutes)
                          setForm({ ...form, authorizedUnits: Number.isFinite(units) ? String(units) : '' })
                        } else {
                          const units = Number(form.authorizedUnits)
                          setAuthorizedHours(
                            form.authorizedUnits && Number.isFinite(units)
                              ? String(Math.round(unitsToHours(units, formUnitMinutes) * 100) / 100)
                              : ''
                          )
                        }
                        setAmountMode(mode)
                      }}
                      className={`px-2 py-1 ${
                        amountMode === mode ? 'bg-primary-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      {mode === 'hours' ? 'Hours' : 'Units'}
                    </button>
                  ))}
                </div>
              </div>
              {amountMode === 'hours' ? (
                <input
                  type="number"
                  min="0.25"
                  step="0.25"
                  value={authorizedHours}
                  onChange={(e) => setAuthorizedHours(e.target.value)}
                  className="w-full border border-gray-300 rounded-md px-3 py-2"
                />
              ) : (
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={form.authorizedUnits}
                  onChange={(e) => setForm({ ...form, authorizedUnits: e.target.value })}
                  className="w-full border border-gray-300 rounded-md px-3 py-2"
                />
              )}
              <div className="text-xs text-gray-500 mt-1">{amountHint}</div>
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
              <textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full border border-gray-300 rounded-md px-3 py-2"
                rows={3}
              />
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-2 bg-primary-600 text-white rounded-md hover:bg-primary-700"
            >
              {editing ? 'Update Authorization' : 'Create Authorization'}
            </button>
          </div>
        </div>
      )}

      <div className="bg-white shadow overflow-hidden sm:rounded-md">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                {!fixedClientId && (
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Client</th>
                )}
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Insurance</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">CPT Code</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Code Name</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Service Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Applies To</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Date Range</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Authorized</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Used</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Remaining</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {authorizations.map((auth) => {
                const unitMinutes = auth.unitMinutes || 15
                const used = auth.usedUnitsAuthRange || 0
                const remaining = auth.authorizedUnits - used
                const usedPct = auth.authorizedUnits > 0 ? Math.min(100, (used / auth.authorizedUnits) * 100) : 0
                const status = getAuthStatus(auth, today)
                const barColor =
                  remaining <= 0
                    ? 'bg-red-500'
                    : remaining / auth.authorizedUnits < LOW_BALANCE_FRACTION
                      ? 'bg-amber-500'
                      : 'bg-green-500'
                return (
                <tr key={auth.id} className="hover:bg-gray-50">
                  {!fixedClientId && <td className="px-4 py-3 text-sm text-gray-900">{auth.client.name}</td>}
                  <td className="px-4 py-3 text-sm text-gray-900">{auth.insurance.name}</td>
                  <td className="px-4 py-3 text-sm text-gray-900">{auth.cptCode}</td>
                  <td className="px-4 py-3 text-sm text-gray-900">{auth.codeName}</td>
                  <td className="px-4 py-3 text-sm text-gray-900">{formatServiceType(auth.serviceType)}</td>
                  <td className="px-4 py-3 text-sm text-gray-900">{auth.appliesTo}</td>
                  <td className="px-4 py-3 text-sm text-gray-900">
                    {format(parseDateOnlyToLocal(auth.startDate), 'MM/dd/yyyy')} - {format(parseDateOnlyToLocal(auth.endDate), 'MM/dd/yyyy')}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900 whitespace-nowrap">
                    <div className="font-medium">{formatHours(unitsToHours(auth.authorizedUnits, unitMinutes))}</div>
                    <div className="text-xs text-gray-500">{formatUnits(auth.authorizedUnits)}</div>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900 whitespace-nowrap">
                    <div className="font-medium">{formatHours(unitsToHours(used, unitMinutes))}</div>
                    <div className="text-xs text-gray-500">{formatUnits(used)}</div>
                    <div
                      className="mt-1 h-1.5 w-24 bg-gray-200 rounded-full overflow-hidden"
                      title={`${Math.round(usedPct)}% used`}
                    >
                      <div className={`h-full ${barColor}`} style={{ width: `${usedPct}%` }} />
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900 whitespace-nowrap">
                    <div className={`font-medium ${remaining < 0 ? 'text-red-700' : ''}`}>
                      {remaining < 0 ? '-' : ''}
                      {formatHours(unitsToHours(Math.abs(remaining), unitMinutes))}
                    </div>
                    <div className="text-xs text-gray-500">
                      {remaining < 0 ? '-' : ''}
                      {formatUnits(Math.abs(remaining))}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900">
                    <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${status.className}`}>
                      {status.label}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-900">
                    <div className="flex items-center space-x-2">
                      <button
                        type="button"
                        onClick={() => openEditForm(auth)}
                        className="text-blue-600 hover:text-blue-800"
                        title="Edit"
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(auth)}
                        className="text-red-600 hover:text-red-800"
                        title="Deactivate"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {authorizations.length === 0 && (
          <div className="text-center py-12 text-gray-500">
            {fixedClientId ? 'No authorizations for this client yet' : 'No insurance codes found'}
          </div>
        )}
      </div>
    </div>
  )
}
