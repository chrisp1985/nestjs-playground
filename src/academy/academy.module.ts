import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AcademyPlayer } from './academy-player.entity.js';
import { AcademyController } from './academy.controller.js';
import { AcademyService } from './academy.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([AcademyPlayer]),
  ],
  controllers: [AcademyController],
  providers: [AcademyService],
  exports: [AcademyService],
})
export class AcademyModule {}