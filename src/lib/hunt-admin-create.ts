/**
 * Admin-entered hunt reservations: bookings made by phone, text, Venmo, or a private guest
 * page that never went through the public reserve form.
 *
 * Prices are whatever was agreed with the hunter, so these use the `group_flat` model:
 * the lead hunter owes `totalDeposit` then `balanceDue`, and the rest of the party owes nothing
 * on their own. That keeps "Outstanding" and the deposits list correct with custom amounts.
 */
import {
  HUNT_PAYMENT_METHODS,
  appendHuntEvent,
  createDraftReservation,
  markHunterBalancePaid,
  markHunterDepositPaid,
  type HuntHunter,
  type HuntPaymentMethod,
  type HuntReservation,
} from './hunt-reservations';
import { HUNT_MAX_HUNTERS } from './hunt-pricing';

export type AdminReservationInput = {
  huntYear: number;
  /** A configured week id (`w1`…) or a free label such as "Gun season, Dec 5–13". */
  preferredWeek: string;
  hunters: HuntHunter[];
  totalHuntCost: number;
  totalDeposit: number;
  depositPaid: boolean;
  depositMethod?: HuntPaymentMethod | null;
  depositRef?: string | null;
  /** YYYY-MM-DD the deposit came in; defaults to now. */
  depositPaidOn?: string | null;
  balancePaid: boolean;
  balanceMethod?: HuntPaymentMethod | null;
  balanceRef?: string | null;
  balancePaidOn?: string | null;
  notes?: string | null;
};

export type AdminReservationResult =
  | { ok: true; reservation: HuntReservation }
  | { ok: false; error: string };

function money(n: unknown): number | null {
  const v = typeof n === 'string' ? Number(n.replace(/[$,\s]/g, '')) : Number(n);
  if (!Number.isFinite(v) || v < 0) return null;
  return Math.round(v * 100) / 100;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function method(v: unknown): HuntPaymentMethod | null {
  return typeof v === 'string' && (HUNT_PAYMENT_METHODS as readonly string[]).includes(v)
    ? (v as HuntPaymentMethod)
    : null;
}

/** Noon Central on the given day, so the date shows the same everywhere. */
function paidAt(day: unknown): string | null {
  const d = str(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return new Date(`${d}T18:00:00.000Z`).toISOString();
}

/** Validate a raw admin form body into an input, or explain what is missing. */
export function parseAdminReservationBody(
  body: Record<string, unknown>
): { ok: true; input: AdminReservationInput } | { ok: false; error: string } {
  const huntYear = Number(body.huntYear);
  if (!Number.isInteger(huntYear) || huntYear < 2020 || huntYear > 2100) {
    return { ok: false, error: 'Pick a hunt year.' };
  }
  const preferredWeek = str(body.preferredWeek);
  if (!preferredWeek) return { ok: false, error: 'Pick a week or type a custom one.' };

  const rawHunters = Array.isArray(body.hunters) ? body.hunters : [];
  const hunters: HuntHunter[] = [];
  for (let i = 0; i < rawHunters.length; i++) {
    const h = (rawHunters[i] ?? {}) as Record<string, unknown>;
    const hunter = {
      firstName: str(h.firstName),
      lastName: str(h.lastName),
      email: str(h.email),
      phone: str(h.phone),
      state: str(h.state).toUpperCase(),
    };
    const filled = Object.values(hunter).filter(Boolean).length;
    if (filled === 0) continue; // blank extra row
    const label = i === 0 ? 'The lead hunter' : `Hunter ${i + 1}`;
    if (filled < 5) {
      return { ok: false, error: `${label} needs a first name, last name, email, phone, and state.` };
    }
    hunters.push(hunter);
  }
  if (hunters.length === 0) return { ok: false, error: 'Add the lead hunter.' };
  if (hunters.length > HUNT_MAX_HUNTERS) {
    return { ok: false, error: `A party can have at most ${HUNT_MAX_HUNTERS} hunters.` };
  }

  const totalHuntCost = money(body.totalHuntCost);
  if (totalHuntCost === null || totalHuntCost <= 0) {
    return { ok: false, error: 'Enter the total price for the hunt.' };
  }
  const totalDeposit = money(body.totalDeposit ?? 0);
  if (totalDeposit === null || totalDeposit > totalHuntCost) {
    return { ok: false, error: 'The deposit must be between $0 and the total price.' };
  }

  const depositPaid = Boolean(body.depositPaid);
  const balancePaid = Boolean(body.balancePaid);
  const depositMethod = method(body.depositMethod);
  const balanceMethod = method(body.balanceMethod);
  if (depositPaid && !depositMethod) return { ok: false, error: 'Say how the deposit was paid.' };
  if (balancePaid && !balanceMethod) return { ok: false, error: 'Say how the balance was paid.' };

  return {
    ok: true,
    input: {
      huntYear,
      preferredWeek,
      hunters,
      totalHuntCost,
      totalDeposit,
      depositPaid,
      depositMethod,
      depositRef: str(body.depositRef) || null,
      depositPaidOn: str(body.depositPaidOn) || null,
      balancePaid,
      balanceMethod,
      balanceRef: str(body.balanceRef) || null,
      balancePaidOn: str(body.balancePaidOn) || null,
      notes: str(body.notes) || null,
    },
  };
}

export function buildAdminReservation(input: AdminReservationInput): AdminReservationResult {
  let r: HuntReservation;
  try {
    r = createDraftReservation({
      huntYear: input.huntYear,
      preferredWeek: input.preferredWeek,
      pricingModel: 'group_flat',
      mealPackage: false,
      hunters: input.hunters,
      huntCostPerPerson: 0,
      mealPackageCost: 0,
      totalHuntCost: input.totalHuntCost,
      depositPerPerson: 0,
      totalDeposit: input.totalDeposit,
      balanceDue: Math.round((input.totalHuntCost - input.totalDeposit) * 100) / 100,
      notes: input.notes ?? null,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  r = {
    ...r,
    events: [
      {
        at: r.createdAt,
        kind: 'created',
        detail: 'Entered by admin (booked outside the website)',
        hunterIndex: null,
      },
    ],
  };

  // The lead's payment covers the whole party under group_flat.
  // Paying the whole price up front also counts as the deposit.
  const fullyPaid = input.balancePaid;
  if (input.depositPaid || fullyPaid) {
    const m = (input.depositPaid ? input.depositMethod : input.balanceMethod) ?? 'other';
    const ref = input.depositPaid ? input.depositRef ?? null : input.balanceRef ?? null;
    const on = input.depositPaid ? input.depositPaidOn : input.balancePaidOn;
    r = markHunterDepositPaid(r, 0, m, ref, paidAt(on));
  }
  if (fullyPaid) {
    r = markHunterBalancePaid(
      r,
      0,
      input.balanceMethod ?? 'other',
      input.balanceRef ?? null,
      paidAt(input.balancePaidOn)
    );
  }
  if (input.totalDeposit === 0 && !input.depositPaid && !fullyPaid) {
    r = appendHuntEvent(r, 'note', 'No deposit was required for this booking');
  }
  return { ok: true, reservation: r };
}
