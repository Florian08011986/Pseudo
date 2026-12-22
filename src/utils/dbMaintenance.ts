import type { MappingEntry } from '../types/anondesk';

export type DuplicateReason =
  | 'exact_normalized'
  | 'name_variant'
  | 'similar_spelling'
  | 'same_pseudonym';

export interface DuplicateCluster {
  id: string;
  reason: DuplicateReason;
  entries: MappingEntry[];
  suggestedPrimaryId: string;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getCanonicalTokenKey(value: string): string {
  const tokens = normalizeText(value).split(/\s+/).filter(Boolean);
  return tokens.sort().join(' ');
}

function extractNameParts(value: string): { first: string; last: string } | null {
  const cleaned = value
    .replace(/^(herr|frau|dr\.?|prof\.?|patient|patientin)\s+/i, '')
    .trim();
  if (cleaned.includes(',')) {
    const [lastRaw, firstRaw] = cleaned.split(',');
    const last = normalizeText(lastRaw ?? '');
    const first = normalizeText(firstRaw ?? '').split(/\s+/)[0] ?? '';
    if (last.length >= 2 && first.length >= 1) return { first, last };
  }
  const parts = normalizeText(cleaned).split(/\s+/).filter(Boolean);
  if (parts.length === 2) {
    return { first: parts[0], last: parts[1] };
  }
  return null;
}

function isInitialNameMatch(a: string, b: string): boolean {
  const pa = extractNameParts(a);
  const pb = extractNameParts(b);
  if (!pa || !pb) return false;
  if (pa.last !== pb.last) return false;
  if (pa.first === pb.first) return true;
  if (pa.first.length === 1 && pb.first.startsWith(pa.first)) return true;
  if (pb.first.length === 1 && pa.first.startsWith(pb.first)) return true;
  return false;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

function pickPrimaryEntry(entries: MappingEntry[]): MappingEntry {
  return [...entries].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'Aktiv' ? -1 : 1;
    if (a.source !== b.source) {
      const rank = (s: MappingEntry['source']) => (s === 'manuell' ? 0 : s === 'import' ? 1 : 2);
      return rank(a.source) - rank(b.source);
    }
    if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return a.pseudonym.localeCompare(b.pseudonym);
  })[0];
}

const REASON_PRIORITY: Record<DuplicateReason, number> = {
  exact_normalized: 1,
  name_variant: 2,
  same_pseudonym: 3,
  similar_spelling: 4,
};

/**
 * Finds exact duplicates, swapped/initial name variants, near-spelling matches,
 * and entries sharing the same pseudonym ID within a mapping database.
 */
export function findDuplicateClusters(entries: MappingEntry[]): DuplicateCluster[] {
  const n = entries.length;
  if (n < 2) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const edgeReason = new Map<string, DuplicateReason>();

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (cur !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };

  const union = (a: number, b: number, reason: DuplicateReason) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
    const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
    const prev = edgeReason.get(key);
    if (!prev || REASON_PRIORITY[reason] < REASON_PRIORITY[prev]) {
      edgeReason.set(key, reason);
    }
  };

  const normalized = entries.map((e) => normalizeText(e.clearText));
  const tokenKeys = entries.map((e) => getCanonicalTokenKey(e.clearText));

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.category !== b.category) continue;

      if (normalized[i] && normalized[i] === normalized[j]) {
        union(i, j, 'exact_normalized');
        continue;
      }

      if (tokenKeys[i] && tokenKeys[i] === tokenKeys[j]) {
        union(i, j, 'name_variant');
        continue;
      }

      if (a.category === 'patient' && isInitialNameMatch(a.clearText, b.clearText)) {
        union(i, j, 'name_variant');
        continue;
      }

      if (
        a.pseudonym &&
        b.pseudonym &&
        a.pseudonym.toLowerCase() === b.pseudonym.toLowerCase()
      ) {
        union(i, j, 'same_pseudonym');
        continue;
      }

      if (
        normalized[i].length >= 6 &&
        normalized[j].length >= 6 &&
        a.category !== 'date' &&
        a.category !== 'time' &&
        levenshtein(normalized[i], normalized[j]) <= 2
      ) {
        union(i, j, 'similar_spelling');
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(i);
    groups.set(root, list);
  }

  const clusters: DuplicateCluster[] = [];
  for (const [, indices] of groups) {
    if (indices.length < 2) continue;
    let bestReason: DuplicateReason = 'similar_spelling';
    for (let x = 0; x < indices.length; x++) {
      for (let y = x + 1; y < indices.length; y++) {
        const key = `${Math.min(indices[x], indices[y])}:${Math.max(indices[x], indices[y])}`;
        const r = edgeReason.get(key);
        if (r && REASON_PRIORITY[r] < REASON_PRIORITY[bestReason]) {
          bestReason = r;
        }
      }
    }
    const groupEntries = indices.map((idx) => entries[idx]);
    const primary = pickPrimaryEntry(groupEntries);
    clusters.push({
      id: `dup-${primary.id}`,
      reason: bestReason,
      entries: groupEntries,
      suggestedPrimaryId: primary.id,
    });
  }

  return clusters.sort(
    (a, b) => REASON_PRIORITY[a.reason] - REASON_PRIORITY[b.reason]
  );
}

/**
 * Merges a duplicate cluster either by aligning all variants under the primary pseudonym ID
 * (recommended so every spelling continues to match) or by removing duplicate rows.
 */
export function mergeDuplicateCluster(
  entries: MappingEntry[],
  clusterIds: string[],
  primaryId: string,
  strategy: 'unify_pseudonym' | 'delete_duplicates'
): MappingEntry[] {
  const primary = entries.find((e) => e.id === primaryId);
  if (!primary) return entries;
  const clusterSet = new Set(clusterIds);

  if (strategy === 'delete_duplicates') {
    return entries.filter((e) => !clusterSet.has(e.id) || e.id === primaryId);
  }

  return entries.map((e) =>
    clusterSet.has(e.id)
      ? {
          ...e,
          pseudonym: primary.pseudonym,
          status: 'Aktiv',
        }
      : e
  );
}

/**
 * Returns entries whose createdAt date (YYYY-MM-DD) is older than olderThanDays days.
 */
export function findStaleEntries(
  entries: MappingEntry[],
  olderThanDays: number,
  referenceDateIso = new Date().toISOString().slice(0, 10)
): MappingEntry[] {
  if (!Number.isFinite(olderThanDays) || olderThanDays <= 0) return [];
  const refMs = Date.parse(`${referenceDateIso}T00:00:00Z`);
  if (Number.isNaN(refMs)) return [];
  const cutoffMs = refMs - olderThanDays * 24 * 60 * 60 * 1000;

  return entries.filter((entry) => {
    if (!entry.createdAt || !/^\d{4}-\d{2}-\d{2}/.test(entry.createdAt)) return false;
    const entryMs = Date.parse(`${entry.createdAt.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(entryMs)) return false;
    return entryMs < cutoffMs;
  });
}
