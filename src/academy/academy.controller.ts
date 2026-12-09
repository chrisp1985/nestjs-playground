import {
  Controller,
  Get,
  Param,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { AcademyService } from './academy.service.js';
import { AcademyPlayerDto } from './dto/academy-player-response.dto.js';

@ApiTags('Academy')
@Controller('academy/players')
export class AcademyController {
  constructor(
    private readonly academyService: AcademyService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List academy players, sorted by player ID',
  })
  @ApiOkResponse({
    type: AcademyPlayerDto,
    isArray: true,
  })
  async findAll(): Promise<AcademyPlayerDto[]> {
    const players = await this.academyService.findAll();

    return players.map(player =>
      AcademyPlayerDto.fromEntity(player),
    );
  }

  @Get(':playerId')
  @ApiOperation({
    summary: 'Get one academy player',
  })
  @ApiParam({
    name: 'playerId',
    description: 'Academy player identifier',
    example: 'ACA-001',
  })
  @ApiOkResponse({
    type: AcademyPlayerDto,
  })
  @ApiNotFoundResponse({
    description: 'Academy player not found',
  })
  async findOne(
    @Param('playerId') playerId: string,
  ): Promise<AcademyPlayerDto> {
    const player = await this.academyService.findOne(playerId);

    return AcademyPlayerDto.fromEntity(player);
  }
}