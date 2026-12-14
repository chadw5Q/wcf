/// <reference path="../.astro/types.d.ts" />
/// <reference types="@cloudflare/workers-types" />

interface ImportMetaEnv {
  readonly PUBLIC_GA_MEASUREMENT_ID?: string;
  readonly RESEND_API_KEY?: string;
  readonly ORDER_NOTIFICATION_EMAIL?: string;
  readonly RESEND_FROM?: string;
  readonly SITE_URL?: string;
  readonly STRIPE_SECRET_KEY?: string;
  /** Stripe webhook signing secret for POST /api/webhooks/stripe-hunt (deposit checkout). */
  readonly STRIPE_WEBHOOK_SECRET_HUNT?: string;
  /** Optional: internal email when a new hunt deposit is paid (Chad). */
  readonly HUNT_NOTIFY_EMAIL?: string;
  readonly ADMIN_PASSWORD?: string;
  readonly ADMIN_SESSION_SECRET?: string;
  /** Cloudflare Zero Trust team domain, e.g. wcf.cloudflareaccess.com. With CF_ACCESS_AUD, replaces password login. */
  readonly CF_ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting /admin. */
  readonly CF_ACCESS_AUD?: string;
  /** Optional comma-separated admin emails, checked in addition to the Access policy. */
  readonly ADMIN_EMAILS?: string;
  /** HMAC secret for Cal.com webhooks → /api/webhooks/cal-booking (same as Cal webhook “Secret”). */
  readonly CAL_WEBHOOK_SECRET?: string;
  /** ntfy topic name only (e.g. hedge-order); or use NTFY_TOPIC_URL for a full URL. */
  readonly NTFY_TOPIC?: string;
  readonly NTFY_TOPIC_URL?: string;
  /** Private topic: Bearer token (alias: NTFY_TOKEN, same as cal-ntfy-worker). */
  readonly NTFY_ACCESS_TOKEN?: string;
  readonly NTFY_TOKEN?: string;
  readonly NTFY_DISABLE?: string;
  /** HMAC secret for first-party review email links. */
  readonly REVIEW_TOKEN_SECRET?: string;
  /** Shared secret for review cron worker → /api/cron/review-requests. */
  readonly CRON_SHARED_SECRET?: string;
  /** Comma-separated addresses allowed to forward into crm@ (default cchadww@gmail.com). */
  readonly INBOUND_EMAIL_ALLOWLIST?: string;
  /** Set to 1 only to debug a missing Cloudflare DKIM result; leaves crm@ open to spoofed senders. */
  readonly INBOUND_EMAIL_SKIP_DKIM?: string;
  /** Bearer token for the CRM MCP endpoint (POST /api/mcp). At least 32 characters; the endpoint answers 404 until it is set. */
  readonly CRM_MCP_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare namespace App {
  interface Locals {
    /** Set by middleware when the admin is authenticated via Cloudflare Access. */
    adminEmail?: string;
    runtime?: {
      env: {
        ORDERS_KV?: KVNamespace;
        HUNT_KV?: KVNamespace;
        REVIEWS_KV?: KVNamespace;
        PRODUCT_IMAGES?: R2Bucket;
        REVIEW_PHOTOS?: R2Bucket;
        ASSETS?: Fetcher;
      } & Record<string, unknown>;
      cf?: IncomingRequestCfProperties;
      caches?: CacheStorage;
      ctx?: {
        waitUntil: (promise: Promise<unknown>) => void;
        passThroughOnException: () => void;
        props: Record<string, unknown>;
      };
    };
  }
}
