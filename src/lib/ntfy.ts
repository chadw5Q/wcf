import { getServerEnv } from './server-env';

/** Default topic for order alerts (override with NTFY_TOPIC_URL or NTFY_TOPIC). */
const DEFAULT_NTFY_URL = 'https://ntfy.sh/hedge-order';

function readWorkerString(
  workerEnv: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  if (!workerEnv) return undefined;
  const v = workerEnv[key];
  if (typeof v === 'string' && v.trim() !== '') return v.trim();
  return undefined;
}

/** Prefer per-request Worker `env` (same object as KV bindings); then getServerEnv. */
function pick(
  workerEnv: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  return readWorkerString(workerEnv, key) ?? getServerEnv(key);
}

/** Same rules as workers/cal-ntfy-worker: full URL, or topic name → https://ntfy.sh/… */
function resolveNtfyPostUrl(workerEnv?: Record<string, unknown>): string {
  const full = pick(workerEnv, 'NTFY_TOPIC_URL')?.trim() || '';
  if (full.startsWith('https://') || full.startsWith('http://')) {
    return full.replace(/\/+$/, '');
  }
  const topic = pick(workerEnv, 'NTFY_TOPIC')?.trim() || '';
  if (topic) {
    if (topic.startsWith('https://') || topic.startsWith('http://')) {
      return topic.replace(/\/+$/, '');
    }
    return `https://ntfy.sh/${encodeURIComponent(topic)}`;
  }
  return DEFAULT_NTFY_URL;
}

const NTFY_BODY_LOG_MAX = 512;

/** Host + path only (no query/credentials) for logs and admin diagnostics. */
function safeNtfyUrlLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    return path ? `${u.hostname}${path}` : u.hostname;
  } catch {
    return '(invalid URL)';
  }
}

export type NtfyEndpointSummary = {
  disabled: boolean;
  tokenConfigured: boolean;
  /** Where POSTs go (host/path or human-readable default). */
  destinationLabel: string;
};

/**
 * Describe ntfy configuration without secrets (for admin diagnostics).
 * Uses the same resolution rules as {@link publishNtfyNotification}.
 */
export function describeNtfyEndpoint(workerEnv?: Record<string, unknown>): NtfyEndpointSummary {
  const disabledRaw = pick(workerEnv, 'NTFY_DISABLE');
  const disabled = disabledRaw === '1' || disabledRaw?.toLowerCase() === 'true';
  const token =
    pick(workerEnv, 'NTFY_ACCESS_TOKEN')?.trim() || pick(workerEnv, 'NTFY_TOKEN')?.trim();
  const tokenConfigured = Boolean(token);
  if (disabled) {
    return {
      disabled: true,
      tokenConfigured,
      destinationLabel: 'disabled (NTFY_DISABLE)',
    };
  }
  const url = resolveNtfyPostUrl(workerEnv);
  return {
    disabled: false,
    tokenConfigured,
    destinationLabel: safeNtfyUrlLabel(url),
  };
}

export type PublishNtfyOptions = {
  title: string;
  message: string;
  /** Optional click-through URL (ntfy `Click` header). */
  click?: string;
  /** Optional comma-separated emoji tags (ntfy `Tags` header). */
  tags?: string;
  /**
   * Pass `locals.runtime?.env` from API routes on Cloudflare so NTFY_* Wrangler vars are read from
   * the same bindings object as ORDERS_KV (module `getEnv()` alone can miss vars in some builds).
   */
  workerEnv?: Record<string, unknown>;
};

/**
 * Publish a message to [ntfy.sh](https://ntfy.sh). Errors are logged only — callers always continue.
 * For a private topic, set NTFY_ACCESS_TOKEN or NTFY_TOKEN (Bearer) in `.env` / Wrangler secrets.
 */
export async function publishNtfyNotification(options: PublishNtfyOptions): Promise<void> {
  const { workerEnv } = options;
  const disabled = pick(workerEnv, 'NTFY_DISABLE');
  if (disabled === '1' || disabled?.toLowerCase() === 'true') {
    console.warn('[ntfy] publish skipped: NTFY_DISABLE is set');
    return;
  }

  const url = resolveNtfyPostUrl(workerEnv);
  const token =
    pick(workerEnv, 'NTFY_ACCESS_TOKEN')?.trim() || pick(workerEnv, 'NTFY_TOKEN')?.trim();

  // HTTP header values must be Latin-1; swap dashes/quotes and drop anything else that would throw.
  const title = options.title
    .replace(/[\u2012-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x00-\xFF]/g, '')
    .slice(0, 250);
  const headers = new Headers({
    Title: title,
    'Content-Type': 'text/plain; charset=utf-8',
  });
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.click?.trim()) {
    headers.set('Click', options.click.trim());
  }
  if (options.tags?.trim()) {
    headers.set('Tags', options.tags.trim());
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      body: options.message,
      headers,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const preview =
        text.length > NTFY_BODY_LOG_MAX ? `${text.slice(0, NTFY_BODY_LOG_MAX)}…` : text;
      console.error('[ntfy] publish failed:', res.status, safeNtfyUrlLabel(url), preview);
      if (res.status === 401) {
        console.error(
          '[ntfy] hint: private topics need NTFY_ACCESS_TOKEN (or NTFY_TOKEN) as a Worker secret'
        );
      }
    } else {
      console.log('[ntfy] published ok:', res.status, safeNtfyUrlLabel(url));
    }
  } catch (e) {
    console.error('[ntfy] publish error:', e);
  }
}
