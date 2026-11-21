import type { Category, Section, SectionType, Store } from "./types";

export const SECTION_LABEL: Record<SectionType, string> = {
  hero: "Hero banner",
  collection: "Product grid",
  trust: "Shipping & returns strip",
  story: "Brand story",
  reviews: "Customer reviews",
  faq: "Questions",
  newsletter: "Email sign-up",
};

export const DEFAULT_SECTIONS: Section[] = [
  { id: "hero", enabled: true },
  { id: "collection", enabled: true },
  { id: "trust", enabled: true },
  { id: "story", enabled: true },
  { id: "reviews", enabled: true },
  { id: "faq", enabled: false },
  { id: "newsletter", enabled: true },
];

const STORIES: Record<Category, string> = {
  homeware: "Every piece is made in small runs by people who care how it feels in the hand. We'd rather make fewer things that last than more things that don't.",
  skincare: "We started with one question: what does skin actually need? The answer was shorter than the average routine. So that's what we make.",
  clothing: "We make the clothes we wanted and couldn't find: heavier fabrics, better seams, colours that go with everything. Nothing seasonal, nothing disposable.",
  coffee: "We roast in small batches every week and ship within days, so the coffee you open still tastes like the coffee we cupped.",
  jewelry: "Each piece is made from recycled metals and finished by hand. Designed to be worn every day, not saved for best.",
  pet: "Made by dog people, tested by actual dogs. If it doesn't survive our own pack, it doesn't make the shop.",
  general: "We're a small team making a short list of things we're proud of. Every order is packed by hand.",
};

type Defaulted = "experiments" | "announcement" | "sections" | "story" | "faqs" | "subscribers" | "lessons" | "policies" | "business" | "costs" | "pending";
export type StoreInput = Omit<Store, Defaulted> & Partial<Pick<Store, Defaulted>>;

/** Fill in fields added after a store was first saved (and give new stores their defaults). */
export function withDefaults(s: StoreInput): Store {
  const p = s;
  return {
    ...s,
    experiments: p.experiments ?? [],
    announcement: p.announcement ?? `Free shipping on orders over $${Math.round(s.freeShippingCents / 100)}`,
    sections: p.sections ?? DEFAULT_SECTIONS,
    story: p.story ?? { title: "Why we started", body: STORIES[s.category] },
    faqs: p.faqs ?? [
      { q: "When will my order ship?", a: "Orders ship within a few business days, and you'll get a tracking number as soon as yours is on its way. See our shipping policy for delivery times." },
      { q: "What if something arrives damaged?", a: "Send us a photo within a few days of delivery and we'll replace it or refund you. See our returns policy for details." },
      { q: "Do you ship internationally?", a: "We ship to most countries. Rates are shown at checkout." },
    ],
    subscribers: p.subscribers ?? [],
    lessons: p.lessons ?? [],
    policies: p.policies ?? {},
    business: { legalName: s.name, email: "", processingDays: "1–3 business days", deliveryDays: "7–12 business days", returnDays: 0, damageDays: 3, lostDays: 15, country: "United States", ...p.business },
    costs: { supplierShippingCents: 0, feePercent: 2.9, feeFixedCents: 30, ...p.costs },
    pending: p.pending ?? [],
  };
}
