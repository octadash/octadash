import { redirect } from 'next/navigation'

/**
 * The old "Manage costs" page: its parts now live on the product's Costs
 * page (where each cost comes from, and dialogs to add one) and on each
 * account's page in Settings › Integrations. Old links open "Add a cost".
 */
export default async function CostsSetupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  redirect(`/p/${slug}/costs?dialog=add`)
}
