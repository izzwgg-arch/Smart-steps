import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { DashboardNav } from '@/components/DashboardNav'
import { InsurancePayments } from '@/components/invoices/InsurancePayments'
import { remittanceUser } from '@/lib/remittance/server'

export default async function InsurancePaymentsPage() {
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')
  if (!(await remittanceUser())) redirect('/dashboard?error=not-authorized')
  return (
    <div className="min-h-screen">
      <DashboardNav userRole={session.user.role} />
      <main className="max-w-7xl mx-auto py-6 sm:px-6 lg:px-8">
        <InsurancePayments />
      </main>
    </div>
  )
}
