import type { APIRoute } from 'astro';
import { buildAdminReservation, parseAdminReservationBody } from '../../../lib/hunt-admin-create';
import { getHuntKvFromLocals } from '../../../lib/hunt-kv';
import { putReservation } from '../../../lib/hunt-reservations';

export const prerender = false;

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Admin: add a hunt reservation that was booked outside the website, with the agreed price
 * and any payments already received. Sends no emails.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const kv = getHuntKvFromLocals(locals);
  if (!kv) return json({ error: 'HUNT_KV is not bound' }, 503);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (typeof raw !== 'object' || raw === null) return json({ error: 'Body must be an object' }, 400);

  const parsed = parseAdminReservationBody(raw as Record<string, unknown>);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const built = buildAdminReservation(parsed.input);
  if (!built.ok) return json({ error: built.error }, 400);

  await putReservation(kv, built.reservation);
  return json({ success: true, reservationId: built.reservation.id }, 200);
};
