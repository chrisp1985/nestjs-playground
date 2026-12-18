import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import {
  InvalidObservedClubQueryError,
  ObservedClubService,
} from './observed-club.service.js';

@Controller('football')
export class FootballClubController {
  constructor(private readonly clubs: ObservedClubService) {}

  /**
   * GET /football/clubs?leagueId=...&season=...
   *
   * Values are validated by ObservedClubService; typed `unknown` so that a
   * repeated parameter (an array) is rejected rather than coerced.
   */
  @Get('clubs')
  async list(
    @Query('leagueId') leagueId: unknown,
    @Query('season') season: unknown,
  ) {
    try {
      return await this.clubs.list({ leagueId, season });
    } catch (error: unknown) {
      if (error instanceof InvalidObservedClubQueryError) {
        throw new BadRequestException({ message: [...error.issues] });
      }

      throw error;
    }
  }
}
