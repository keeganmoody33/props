import { cardStatusLabel, isRelationshipLevel, levelStatus, type RelationshipStatus } from "./relationship-level";

// The one place that decides who search, tool pages and the sitemap show. The owner was least sure of these
// defaults (decision 2, docs/plans/2026-11-17-launch-readiness.md), so each is a single switch here.

/** A page whose owner never answered "List my page in search" is listed. */
export const LISTED_BY_DEFAULT = true;
/** People who no longer use a tool show on its tool page, under "Used before". Past tools count. */
export const SHOW_PAST_USERS = true;
/** A tool added by name has an identity per owner, so it would split by person and never gather a list of people. */
const PER_OWNER_TOOL_PREFIX = "manual-";
/**
 * Search lists a tool added by name under its name instead, so two people who both add "DaVinci Resolve" meet on one
 * tool page. The directory reserves this prefix, so a named tool never lands on a directory product's page.
 */
export const NAMED_TOOL_PREFIX = "named-";
/** A tool page's slug is handle-shaped, so it is at most this long. */
const TOOL_SLUG_MAX = 39;
/**
 * Symbols that tell one tool from another ("C", "C++" and "C#"), spelled out as words so dropping them never joins two
 * tools. Spaces, hyphens and other punctuation only separate words.
 */
const SPOKEN_SYMBOLS: Readonly<Record<string, string>> = { "+": "plus", "#": "sharp", "&": "and", "@": "at", ".": "dot", "*": "star" };
const SPOKEN_SYMBOL = /[+#&@.*]/g;
/**
 * Everything a named slug may be built from: plain letters and digits, the spoken symbols, and punctuation that only
 * separates words. Any other character, such as "ø", "ß", "日" or "$", has no faithful plain spelling, and dropping it
 * would join "Mø" with "M", so such a name stays off tool pages.
 * https://regex101.com/?regex=%5E%5Ba-z0-9%2B%23%26%40.*%5Cs%5C-_'%E2%80%99!%3F%2C%3A%3B()%2F%22%5D*%24&testString=c%2B%2B%20%26%20m%C3%B8
 */
const NAMED_SLUG_SOURCE = /^[a-z0-9+#&@.*\s\-_'’!?,:;()/"]*$/;

/** The longest search a visitor may send. Longer input is refused, never cut short. */
export const SEARCH_QUERY_MAX = 80;
/** The most words one search may hold; the backend's text search takes no more. */
export const SEARCH_WORDS_MAX = 16;

// Runs of anything but letters and digits, where the search splits words: "clay-code tools" splits into three, "clay" into one.
// https://regex101.com/?regex=%5B%5E%5Cp%7BL%7D%5Cp%7BN%7D%5D%2B&flags=gu&testString=clay-code%20tools
const WORD_BREAK = /[^\p{L}\p{N}]+/u;

/** What a visitor is told when a search can't be sent, or null when it can. */
export function searchProblem(q: string): string | null {
  const term = q.trim();
  if (term.length > SEARCH_QUERY_MAX) return `Search with ${SEARCH_QUERY_MAX} characters or fewer.`;
  if (term.split(WORD_BREAK).filter(Boolean).length > SEARCH_WORDS_MAX) return `Search with ${SEARCH_WORDS_MAX} words or fewer.`;
  return null;
}

/** The most people or tools one search shows. */
export const SEARCH_RESULTS_MAX = 24;
/** The most people one group on a tool page shows at a time. */
export const TOOL_PEOPLE_PAGE = 48;
/**
 * The most tools search lists from one page: its first in the page's order. A sync reads this many rows for a page,
 * so it always sees every row it holds and never writes a tool twice.
 */
export const LISTED_TOOLS_MAX = 500;
/** The longest "continue after" mark a tool page accepts for its next page of people. */
export const TOOL_CURSOR_MAX = 200;

/** The public page as a visitor reads it, after takedowns and the read filters. Null when nothing is public at the handle. */
export type ListingProfile = {
  handle: string;
  displayName: string;
  cards: readonly { product: { slug: string; name: string }; status: RelationshipStatus; level?: string }[];
};

export type SearchListing = {
  page: { handle: string; displayName: string; sortName: string; searchText: string };
  cards: { productSlug: string; productName: string; searchText: string; usedBefore: boolean; levelLabel: string }[];
};

// Matches any combining mark, such as the accent left when "É" is split into "E" and its acute.
// https://regex101.com/?regex=%5Cp%7BM%7D%2B&flags=gu&testString=E%CC%81lodie
const COMBINING_MARKS = /\p{M}+/gu;

/**
 * A name as it is ordered: lower case with accents folded, so "Élodie" sits with E. The database orders the stored key
 * by its characters and bySortName does the same, so the first people it picks are the first the list shows.
 */
const sortKey = (name: string) => name.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();

/**
 * The tool page a card is listed under: a directory product's own slug, or for a tool added by name, its name folded to
 * plain lowercase words ("DaVinci Resolve" and "davinci resolve" meet at named-davinci-resolve), with symbols that
 * name a different tool spelled out (C++ is named-c-plus-plus, never named-c). Null when the name
 * leaves no letters or digits, holds a character with no plain spelling, or is too long for a slug: dropping a
 * character or cutting the name short could join two different tools.
 */
export function listedToolSlug(product: { slug: string; name: string }): string | null {
  if (!product.slug.startsWith(PER_OWNER_TOOL_PREFIX)) return product.slug;
  const folded = product.name.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
  if (!NAMED_SLUG_SOURCE.test(folded)) return null;
  const words = folded.replace(SPOKEN_SYMBOL, symbol => ` ${SPOKEN_SYMBOLS[symbol]} `).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = `${NAMED_TOOL_PREFIX}${words}`;
  return words && slug.length <= TOOL_SLUG_MAX ? slug : null;
}

/** The order people are shown in: by the stored key, character by character, exactly as the database index orders it. */
export function bySortName(a: { sortName: string }, b: { sortName: string }): number {
  return a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : 0;
}

/** Tried, stopped or paused, or with no level and only marked as used before. Testing is current use. */
export function usedBefore(card: { status: RelationshipStatus; level?: string }): boolean {
  return (isRelationshipLevel(card.level) ? levelStatus(card.level) : card.status) === "ARCHIVED";
}

/**
 * What search may hold for one page: nothing unless the page is public, its owner left it listed and it shows a card.
 * Built only from what the page shows, so search can never say more than the page does.
 */
export function searchListing(profile: ListingProfile | null, listedInSearch: boolean | undefined): SearchListing | null {
  if (!profile || !(listedInSearch ?? LISTED_BY_DEFAULT) || profile.cards.length === 0) return null;
  const { handle } = profile;
  // A name that is an email address was never chosen as a name, so the handle stands in for it.
  const displayName = profile.displayName.includes("@") ? handle : profile.displayName;
  const rows = profile.cards
    .filter(card => SHOW_PAST_USERS || !usedBefore(card))
    .flatMap(card => {
      const productSlug = listedToolSlug(card.product);
      if (!productSlug) return [];
      // A named tool's slug words, never its prefix, so a search for "named" doesn't find every tool added by name.
      const slugWords = (productSlug === card.product.slug ? productSlug : productSlug.slice(NAMED_TOOL_PREFIX.length)).replaceAll("-", " ");
      return [{
        productSlug, productName: card.product.name, searchText: `${card.product.name} ${slugWords}`,
        usedBefore: usedBefore(card), levelLabel: cardStatusLabel({ status: card.status, level: isRelationshipLevel(card.level) ? card.level : undefined }),
      }];
    });
  // One person counts once per tool, and current use outranks past use.
  const cards = rows.reduce((kept, row) => {
    const held = kept.get(row.productSlug);
    return held && (row.usedBefore || !held.usedBefore) ? kept : kept.set(row.productSlug, row);
  }, new Map<string, SearchListing["cards"][number]>());
  return {
    page: { handle, displayName, sortName: `${sortKey(displayName)} ${handle}`, searchText: `${handle} ${handle.replaceAll("-", " ")} ${displayName}` },
    cards: [...cards.values()].slice(0, LISTED_TOOLS_MAX),
  };
}

/**
 * A user as a sharing preview depends on them. The search switch saves by itself and changes nothing a preview shows,
 * so it is left out: a preview made before the switch moved is still the one to approve.
 */
export function previewedUser<User extends { listedInSearch?: boolean }>(user: User | undefined): Omit<User, "listedInSearch"> | undefined {
  if (!user) return undefined;
  const shown: Omit<User, "listedInSearch"> & { listedInSearch?: boolean } = { ...user };
  delete shown.listedInSearch;
  return shown;
}
