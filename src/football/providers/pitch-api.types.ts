export interface PitchApiResponse<T> {
    data: T;
}

export interface PitchApiTeam {
    id: string;
    name: string;
    image_url: string | null;
}

export interface PitchApiMatch {
    id: string;
    date: string;
    time_utc: string;
    status: string;
    home_team: PitchApiTeam;
    away_team: PitchApiTeam;
    score_home: number | null;
    score_away: number | null;
}

export interface PitchApiMatchesResponse {
    matches: PitchApiMatch[];
}