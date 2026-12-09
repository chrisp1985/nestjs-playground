import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AcademyPlayer } from './academy-player.entity.js';

@Injectable()
export class AcademyService {
  constructor(
    @InjectRepository(AcademyPlayer)
    private readonly academyRepository: Repository<AcademyPlayer>,
  ) {}

  async findAll(): Promise<AcademyPlayer[]> {
    return this.academyRepository.find({
      order: {
        playerId: 'ASC',
      },
    });
  }

  async findOne(playerId: string): Promise<AcademyPlayer> {
    const player = await this.academyRepository.findOneBy({
      playerId,
    });

    if (!player) {
      throw new NotFoundException(
        `Academy player ${playerId} not found`,
      );
    }

    return player;
  }
}