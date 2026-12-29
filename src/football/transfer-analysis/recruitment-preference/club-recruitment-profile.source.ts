import { readFileSync } from 'node:fs';
import {
  InvalidRecruitmentProfilesError,
  parseRecruitmentProfilesFile,
  type ClubRecruitmentProfile,
} from './club-recruitment-profile.js';

/**
 * Where club recruitment profiles come from. Also the injection token: bind
 * another implementation in TransferAnalysisModule to keep them elsewhere.
 *
 * Null means that the club has no profile. A failed lookup must reject: a
 * list silently ranked without its profile would look like any other.
 */
export abstract class ClubRecruitmentProfileSource {
  abstract findProfile(clubId: string): Promise<ClubRecruitmentProfile | null>;
}

/** Serves configured profiles from memory; without any, the default, none. */
export class ConfiguredClubRecruitmentProfileSource extends ClubRecruitmentProfileSource {
  private readonly byClub: ReadonlyMap<string, ClubRecruitmentProfile>;

  constructor(profiles: readonly ClubRecruitmentProfile[] = []) {
    super();
    this.byClub = new Map(profiles.map((item) => [item.clubId, item]));
  }

  /**
   * Loads the file named by RECRUITMENT_PROFILES_FILE, or nothing when it is
   * not set. A file that is set but unreadable or invalid throws, so the
   * application does not start and rank as if no profile were configured.
   */
  static fromFile(path: string | undefined) {
    if (!path?.trim()) {
      return new ConfiguredClubRecruitmentProfileSource();
    }

    let decoded: unknown;

    try {
      decoded = JSON.parse(readFileSync(path.trim(), 'utf8'));
    } catch (error: unknown) {
      throw new InvalidRecruitmentProfilesError([
        `RECRUITMENT_PROFILES_FILE could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`,
      ]);
    }

    return new ConfiguredClubRecruitmentProfileSource(
      parseRecruitmentProfilesFile(decoded),
    );
  }

  async findProfile(clubId: string): Promise<ClubRecruitmentProfile | null> {
    return this.byClub.get(clubId) ?? null;
  }
}
