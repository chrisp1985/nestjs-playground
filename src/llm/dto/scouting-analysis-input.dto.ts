import type { ScoutingResponse } from '../../scouting/dto/scouting-response.dto.js';

export type PolicyContext = {
  id: string;
  text: string;
  documentId?: string;
  version?: string;
  sourceFilename?: string;
  pageNumber?: number;
  similarity?: number;
};

export type ScoutingAnalysisInput = {
  scouting: ScoutingResponse;
  policies: readonly PolicyContext[];
};