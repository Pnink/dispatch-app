/**
 * Orders → your supplier's Discord channel, through a channel webhook.
 * Their process: you tell them about the order, they invoice you (PayPal), then ship and give you tracking.
 * The webhook URL is kept in DATA_DIR/settings.json, never sent to the browser or put in backups/CSV.
 * DISCORD_FAKE_URL (tests only) sends to a local test server instead of Discord.
 */
import "server-only";
import { cityLine } from "../address";
import type { Order, Store } from "../types";
import { readDB, readSettings, updateStoreOnServer } from "./db";

export const validWebhook = (u: string) => /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,120}$/.test(u);
export const maskWebhook = (u?: string) => (u ? `${u.slice(0, u.lastIndexOf("/") + 5)}…` : null);

export function orderMessage(s: Store, o: Order) {
  const c = o.customer;
  const items = o.items
    .map((i) => {
      const ref = s.products.find((p) => p.id === i.productId)?.supplierRef;
      return `• ${i.qty} × ${i.title}${i.variant ? ` (${i.variant})` : ""}${ref ? `\n   ↳ ${ref}` : ""}`;
    })
    .join("\n");
  const msg = [
    `**New order #${o.number}**: please send the invoice 🙏`,
    "",
    "**Items**",
    items,
    "",
    "**Ship to**",
    c.name,
    c.address,
    cityLine(c),
    c.phone ? `Phone: ${c.phone}` : null,
    "",
    `Please reply here with the tracking number for **#${o.number}**. Thanks!`,
  ]
    .filter((x) => x !== null)
    .join("\n");
  return msg.slice(0, 1990); // Discord's limit is 2000 characters
}

async function post(content: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const url = process.env.DISCORD_FAKE_URL || (await readSettings()).supplierWebhook;
  if (!url) return { ok: false, error: "Add your supplier's Discord webhook in Settings → Supplier first." };
  try {
    const r = await fetch(`${url}?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // allowed_mentions: none, so nothing in an order (e.g. a name like "@everyone") can ping anyone
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      cache: "no-store",
    });
    if (r.ok) return { ok: true };
    if (r.status === 404 || r.status === 401) return { ok: false, error: "Discord says this webhook doesn't exist any more. Ask your supplier for a new link." };
    if (r.status === 429) return { ok: false, error: "Discord is rate-limiting; try again in a minute." };
    return { ok: false, error: `Discord answered ${r.status}.` };
  } catch {
    return { ok: false, error: "Couldn't reach Discord." };
  }
}

export async function sendTestMessage(storeName: string) {
  return post(`🧪 **Test from ${storeName}**: this is how new orders will appear in this channel. No action needed.`);
}

/** Post one order and remember when (or why it failed). */
export async function sendOrderToSupplier(slug: string, orderId: string) {
  const s = (await readDB()).stores.find((x) => x.slug === slug);
  const o = s?.orders.find((x) => x.id === orderId);
  if (!s || !o) return { ok: false as const, error: "Order not found." };
  if (o.status === "refunded") return { ok: false as const, error: "This order was refunded." };
  const r = await post(orderMessage(s, o));
  const supplier = r.ok ? { sentAt: new Date().toISOString() } : { ...o.supplier, error: r.error };
  await updateStoreOnServer(slug, async (st) => ({ store: { ...st, orders: st.orders.map((x) => (x.id === orderId ? { ...x, supplier } : x)) }, result: true }));
  return r;
}

/** Called when a real (live) payment is recorded. */
export async function autoSend(slug: string, order: Order, live: boolean) {
  if (!live) return; // test-mode and demo orders never go to the supplier automatically
  const st = await readSettings();
  if (st.supplierAuto === false || !st.supplierWebhook) return;
  await sendOrderToSupplier(slug, order.id).catch(() => undefined);
}
