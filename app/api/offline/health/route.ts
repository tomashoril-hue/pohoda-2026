import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { getGlobalAccess } from '@/lib/globalRoles'
import { checkActorRateLimit, checkRateLimit, rateLimitResponse } from '@/lib/rateLimit'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const ipLimit = checkRateLimit(req, 'offline-health', 120, 10 * 60 * 1000)
    if (!ipLimit.ok) return rateLimitResponse(ipLimit)

    const actor = await getCurrentUser()
    if (!actor) {
      return NextResponse.json({ error: 'Nie si prihlásený.' }, { status: 401 })
    }

    const access = await getGlobalAccess(actor.id)
    if (!access.canUseFoodIssue) {
      return NextResponse.json({ error: 'Nemáš oprávnenie na výdaj stravy.' }, { status: 403 })
    }

    const actorLimit = checkActorRateLimit(actor.id, 'offline-health', 90, 10 * 60 * 1000)
    if (!actorLimit.ok) return rateLimitResponse(actorLimit)

    return NextResponse.json(
      { ok: true },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    )
  } catch {
    return NextResponse.json({ error: 'Kontrola pripojenia zlyhala.' }, { status: 503 })
  }
}
