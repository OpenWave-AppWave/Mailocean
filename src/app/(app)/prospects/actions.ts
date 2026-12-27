"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apolloConfigured, EMAIL_STATUSES, EMPLOYEE_RANGES, SENIORITIES } from "@/lib/apollo";
import { apifyConfigured } from "@/lib/apify";
import { MAX_AREAS, MAX_LAT, MAX_RADIUS_KM, MIN_RADIUS_KM } from "@/lib/maps-areas";
import { MAX_MAPS_PLACES, mapsPlaces } from "@/lib/maps-cost";
import { withoutQueryValues } from "@/lib/db";
import { addApolloPeople, addMapsPlaces, apolloErrorCode, MAX_SELECTION, refreshMapsSearch, searchApollo, startMapsSearch, takeOrder } from "@/lib/prospects";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { toStorable } from "@/lib/contact-import";
import { db } from "@/lib/db";
import { contactList } from "@/db/schema";
import { eq } from "drizzle-orm";

const id = z.uuid();
const words = (max: number) => z.array(z.string().trim().min(1).max(100)).max(max);

const filters = z.object({
  titles: words(50),
  similarTitles: z.boolean(),
  seniorities: z.array(z.enum(SENIORITIES)).max(SENIORITIES.length),
  personLocations: words(20),
  companyLocations: words(20),
  employeeRanges: z.array(z.enum(EMPLOYEE_RANGES)).max(EMPLOYEE_RANGES.length),
  revenueMin: z.number().int().min(0).max(1e12).nullable(),
  revenueMax: z.number().int().min(0).max(1e12).nullable(),
  industries: words(20),
  keywords: z.string().trim().max(200),
  technologies: words(20),
  domains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(1000),
  excludeDomains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(1000),
  emailStatuses: z.array(z.enum(EMAIL_STATUSES)).max(EMAIL_STATUSES.length),
});
export type FilterInput = z.input<typeof filters>;

async function listExists(listId: string) {
  if (!id.safeParse(listId).success) return false;
  const [row] = await db.select({ id: contactList.id }).from(contactList).where(eq(contactList.id, listId));
  return Boolean(row);
}

export async function searchApolloAction(input: FilterInput, page: number) {
  const { user } = await requireMember();
  if (!(await apolloConfigured())) return { ok: false, error: "apollo_not_configured" } as const;
  const parsed = filters.safeParse(input);
  if (!parsed.success || !Number.isInteger(page) || page < 1 || page > 500) return { ok: false, error: "invalid_filters" } as const;
  if (!allow(`apollo-search:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  try {
    return { ok: true, ...(await withoutQueryValues(searchApollo(parsed.data, page))) } as const;
  } catch (error) {
    return { ok: false, error: apolloErrorCode(error) } as const;
  }
}

/** `order`: made by the page, one for each "yes"; the same one again after a lost answer. */
export async function addApolloAction(ids: string[], listId: string, order: string) {
  const { user } = await requireMember();
  if (!(await apolloConfigured())) return { ok: false, error: "apollo_not_configured" } as const;
  if (!z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(MAX_SELECTION).safeParse(ids).success || !z.uuid().safeParse(order).success || !(await listExists(listId))) return { ok: false, error: "invalid_selection" } as const;
  if (!(await withoutQueryValues(takeOrder(order)))) return { ok: false, error: "already_ordered" } as const;
  // Each reveal spends Apollo credits.
  if (!allow(`apollo-reveal:${user.id}`, 10, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  try {
    const summary = await withoutQueryValues(addApolloPeople(user.id, ids, listId));
    revalidatePath("/contacts", "layout");
    return { ok: true, summary } as const;
  } catch (error) {
    return { ok: false, error: apolloErrorCode(error) } as const;
  }
}

// Printable text only: control characters could never be stored, and the paid run would be lost.
const phrase = z.string().trim().min(2).max(100).regex(/^[^\p{Cc}\p{Cs}]+$/u).transform(toStorable);
const area = z.object({
  lat: z.number().min(-MAX_LAT).max(MAX_LAT),
  lng: z.number().min(-180).max(180),
  radiusKm: z.number().int().min(MIN_RADIUS_KM).max(MAX_RADIUS_KM),
});
const mapsInput = z
  .object({
    terms: z.array(phrase).min(1).max(10),
    // Optional when map areas are given: they replace it.
    location: z.literal("").or(phrase),
    areas: z.array(area).max(MAX_AREAS).optional(),
    perTerm: z.number().int().min(1).max(200),
    minStars: z.enum(["", "three", "threeAndHalf", "four", "fourAndHalf"]),
    withWebsite: z.boolean(),
    skipClosed: z.boolean(),
    emails: z.boolean(),
  })
  .refine((i) => i.location !== "" || (i.areas?.length ?? 0) > 0, { message: "no_location" })
  .refine((i) => mapsPlaces(i) <= MAX_MAPS_PLACES, { message: "too_many_places" });
export type MapsFormInput = z.input<typeof mapsInput>;

export async function startMapsAction(input: MapsFormInput) {
  const { user } = await requireMember();
  if (!(await apifyConfigured())) return { ok: false, error: "apify_not_configured" } as const;
  const parsed = mapsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_filters" } as const;
  if (!allow(`maps-search:${user.id}`, 10, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(startMapsSearch(user.id, parsed.data));
  revalidatePath("/prospects/maps");
  return result;
}

export async function refreshMapsAction(searchId: string) {
  await requireMember();
  if (!id.safeParse(searchId).success) return null;
  return withoutQueryValues(refreshMapsSearch(searchId));
}

export async function addMapsAction(searchId: string, placeIds: string[], listId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(searchId).success || !z.array(z.string().min(1).max(200)).min(1).max(MAX_SELECTION).safeParse(placeIds).success || !(await listExists(listId))) {
    return { ok: false, error: "invalid_selection" } as const;
  }
  if (!allow(`maps-add:${user.id}`, 30, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  const summary = await withoutQueryValues(addMapsPlaces(user.id, searchId, placeIds, listId));
  revalidatePath("/contacts", "layout");
  return { ok: true, summary } as const;
}
