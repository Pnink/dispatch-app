/** Owner-only: the supplier's Discord webhook (saved on the server; only a masked version is ever returned). */
import type { NextRequest } from "next/server";
import { body, json, rateLimit, sameOrigin } from "@/lib/server/http";
import { readSettings, writeSettings } from "@/lib/server/db";
import { maskWebhook, sendTestMessage, validWebhook } from "@/lib/server/supplier";

export const dynamic = "force-dynamic";

const view = (s: { supplierWebhook?: string; supplierAuto?: boolean }) => ({ configured: !!s.supplierWebhook, masked: maskWebhook(s.supplierWebhook), auto: s.supplierAuto !== false });

export async function GET() {
  return json(view(await readSettings()));
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return json({ error: "Bad origin." }, 403);
  const b = await body<{ url?: string | null; auto?: boolean }>(req, 2_000);
  if (!b) return json({ error: "Bad request." }, 400);
  const patch: { supplierWebhook?: string; supplierAuto?: boolean } = {};
  if (b.url === null || b.url === "") patch.supplierWebhook = undefined;
  else if (typeof b.url === "string") {
    const u = b.url.trim();
    if (!validWebhook(u)) return json({ error: "That isn't a Discord webhook link. It starts with https://discord.com/api/webhooks/" }, 400);
    patch.supplierWebhook = u;
  }
  if (typeof b.auto === "boolean") patch.supplierAuto = b.auto;
  return json(view(await writeSettings(patch)));
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return json({ error: "Bad origin." }, 403);
  if (!rateLimit("supplier-test", req, 5, 60_000)) return json({ error: "Slow down a little." }, 429);
  const b = await body<{ store?: string }>(req, 2_000);
  const out = await sendTestMessage(typeof b?.store === "string" ? b.store.slice(0, 80) : "your store");
  return out.ok ? json({ sent: true }) : json({ error: out.error }, 400);
}
