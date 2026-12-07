/** Phone push (ntfy) to Chad when a hunt deposit is paid, or promised by Venmo/check. */
import { formatUsd } from './format-order';
import { getWeekLabel } from './hunt-weeks';
import type { HuntReservation } from './hunt-reservations';
import { publishNtfyNotification } from './ntfy';
import { getServerEnv } from './server-env';

function depositsListUrl(): string {
  const base = (getServerEnv('SITE_URL') || 'https://williamscreekfarms.com').replace(/\/+$/, '');
  return `${base}/admin/deposits?list=hunters`;
}

export type HuntDepositPushInput = {
  /** paid: Stripe confirmed it. promised: customer chose Venmo or check; check before marking paid. */
  kind: 'paid' | 'promised';
  /** How they paid, for the message (Card, ACH, Venmo, Check). */
  railLabel: string;
  amountUsd: number;
  /** Set for a single hunter's portal deposit; omit for the whole party. */
  hunterIndex?: number | null;
  workerEnv?: Record<string, unknown>;
};

export async function pushHuntDeposit(r: HuntReservation, input: HuntDepositPushInput): Promise<void> {
  const lead = r.hunters[0];
  const leadName = lead ? `${lead.firstName} ${lead.lastName}`.trim() : 'Unknown';
  const hunter = input.hunterIndex != null ? r.hunters[input.hunterIndex] : undefined;
  const who = hunter && input.hunterIndex !== 0 ? `${hunter.firstName} ${hunter.lastName} (${leadName} party)` : leadName;
  const week = `${r.huntYear} · ${getWeekLabel(r.huntYear, r.preferredWeek) ?? r.preferredWeek}`;
  const amount = formatUsd(input.amountUsd);

  const title =
    input.kind === 'paid'
      ? `Hunt deposit paid: ${who} - ${amount}`
      : `Hunt deposit by ${input.railLabel} (check it): ${who}`;

  const lines = [
    input.kind === 'paid'
      ? `${amount} by ${input.railLabel}, confirmed by Stripe.`
      : `${amount} promised by ${input.railLabel}. Mark it paid on the reservation once it arrives.`,
    `${r.hunters.length} hunter${r.hunters.length === 1 ? '' : 's'} · ${week}`,
    lead?.phone ? `Phone: ${lead.phone}` : '',
    lead?.email ? `Email: ${lead.email}` : '',
  ].filter(Boolean);

  await publishNtfyNotification({
    title,
    message: lines.join('\n'),
    click: depositsListUrl(),
    tags: input.kind === 'paid' ? 'moneybag,deer' : 'hourglass,deer',
    workerEnv: input.workerEnv,
  });
}
