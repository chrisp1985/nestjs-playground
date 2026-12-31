import { ageOn } from '../../transfer-analysis/recruitment-evidence/player-age.js';
import { RECRUITMENT_EVIDENCE_LIMITS } from '../../transfer-analysis/recruitment-evidence/recruitment-evidence.file.js';
import type { CompletedTransferType } from '../../transfer-analysis/recruitment-evidence/recruitment-evidence.types.js';
import {
  API_FOOTBALL_SOURCE,
  type ApiFootballTransfer,
  type ApiFootballTransferClub,
} from '../api-football.types.js';

/*
 * From validated provider data to the records that are stored. Pure. Nothing
 * is guessed: what the provider does not state stays null or not_stated.
 */

/** A transfer as the provider listed it, whether or not it can be used. */
export interface TransferEntry {
  entryKey: string;
  providerDate: string | null;
  /** Null when the provider's date is missing or not a real date. */
  transferDate: string | null;
  providerType: string | null;
  transferType: CompletedTransferType;
  fromProviderClubId: string | null;
  fromProviderClubName: string | null;
  toProviderClubId: string | null;
  toProviderClubName: string | null;
}

/** Where a claim can be checked. Holds no key: that is a header. */
export function referenceTo(endpoint: string): string {
  return `${API_FOOTBALL_SOURCE} v3 GET ${endpoint}`;
}

/** The date if it is a real one written as YYYY-MM-DD, otherwise null. */
export function realDate(value: string | null): string | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : null;
}

/** By the same limits as any other recruitment evidence. */
export function isPlausibleDateOfBirth(
  dateOfBirth: string,
  observedOn: string,
): boolean {
  const age = ageOn(dateOfBirth, observedOn);
  const { minAge, maxAge } = RECRUITMENT_EVIDENCE_LIMITS;

  return age >= minAge && age <= maxAge;
}

/**
 * Only "Loan" says what kind of move it was. A fee or "Free" says what it
 * cost and "N/A" says nothing, so these stay not stated. So does the end of a
 * loan, which the stored types do not have: the provider's own text is stored
 * beside it, and tells a loan return when the evidence is read.
 */
export function transferType(providerType: string | null) {
  return (
    providerType?.toLowerCase() === 'loan' ? 'loan' : 'not_stated'
  ) satisfies CompletedTransferType;
}

/** One entry for each distinct transfer: the provider can repeat them. */
export function transferEntries(
  transfers: readonly ApiFootballTransfer[],
): TransferEntry[] {
  const entries = new Map<string, TransferEntry>();

  for (const { date, type, from, to } of transfers) {
    const entryKey = JSON.stringify([date, type, clubKey(from), clubKey(to)]);

    if (!entries.has(entryKey)) {
      entries.set(entryKey, {
        entryKey,
        providerDate: date,
        transferDate: realDate(date),
        providerType: type,
        transferType: transferType(type),
        fromProviderClubId: idText(from.id),
        fromProviderClubName: from.name,
        toProviderClubId: idText(to.id),
        toProviderClubName: to.name,
      });
    }
  }

  return [...entries.values()];
}

/** By id, so that a renamed club stays the same. */
function clubKey({ id, name }: ApiFootballTransferClub) {
  return id === null ? { name } : id;
}

function idText(id: number | null): string | null {
  return id === null ? null : String(id);
}
