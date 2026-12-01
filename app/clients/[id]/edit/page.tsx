import Link from 'next/link'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { authOptions } from '@/lib/auth'
import { DashboardNav } from '@/components/DashboardNav'
import { ClientForm } from '@/components/clients/ClientForm'
import { InsuranceCodesPage } from '@/components/insurance-codes/InsuranceCodesPage'
import { prisma } from '@/lib/prisma'

type ClientTab = 'details' | 'authorizations'

export default async function EditClientPage({
  params,
  searchParams,
}: {
  params: { id: string }
  searchParams?: { tab?: string }
}) {
  const session = await getServerSession(authOptions)

  if (!session) {
    redirect('/login')
  }

  const [client, insurances] = await Promise.all([
    prisma.client.findUnique({
      where: { id: params.id },
    }),
    prisma.insurance.findMany({
      where: { active: true, deletedAt: null },
      orderBy: { name: 'asc' },
    }),
  ])

  if (!client || client.deletedAt) {
    redirect('/clients')
  }

  // The authorization APIs (/api/admin/insurance-codes/*) are admin-only, so the
  // tab is too — anyone else just gets the details form as before.
  const canSeeAuthorizations = session.user.role === 'ADMIN' || session.user.role === 'SUPER_ADMIN'
  const tab: ClientTab =
    canSeeAuthorizations && searchParams?.tab === 'authorizations' ? 'authorizations' : 'details'

  const tabs: { key: ClientTab; label: string }[] = [
    { key: 'details', label: 'Client Details' },
    { key: 'authorizations', label: 'Authorizations' },
  ]

  return (
    <div className="min-h-screen">
      <DashboardNav userRole={session.user.role} />
      <main
        className={`${tab === 'authorizations' ? 'max-w-7xl' : 'max-w-4xl'} mx-auto py-6 sm:px-6 lg:px-8`}
      >
        <div className="px-4 py-6 sm:px-0">
          <div className="mb-6">
            <Link
              href="/clients"
              className="inline-flex items-center text-white hover:text-gray-200 mb-4"
            >
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to Clients
            </Link>
            <h1 className="text-3xl font-bold text-gray-900">{client.name}</h1>
          </div>

          {canSeeAuthorizations && (
            <div className="mb-6 border-b border-gray-200">
              <nav className="-mb-px flex space-x-6">
                {tabs.map((item) => (
                  <Link
                    key={item.key}
                    href={
                      item.key === 'details'
                        ? `/clients/${client.id}/edit`
                        : `/clients/${client.id}/edit?tab=${item.key}`
                    }
                    className={`pb-3 px-1 border-b-2 text-sm font-medium ${
                      tab === item.key
                        ? 'border-primary-600 text-primary-700'
                        : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                    }`}
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            </div>
          )}

          {tab === 'authorizations' ? (
            <InsuranceCodesPage fixedClientId={client.id} />
          ) : (
            <ClientForm client={client} insurances={insurances} hideHeader />
          )}
        </div>
      </main>
    </div>
  )
}
