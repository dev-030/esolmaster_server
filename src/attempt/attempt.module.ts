import { Module } from '@nestjs/common';
import { AttemptService } from './attempt.service';
import { AttemptController } from './attempt.controller';
import { GuardModule } from 'src/guards/guard.module';
import { PrismaModule } from 'src/database/prisma.module';
import { BadgeModule } from 'src/badge/badge.module';
import { MockTestModule } from 'src/mock-test/mock-test.module';

@Module({
  imports: [GuardModule, PrismaModule, BadgeModule, MockTestModule],
  controllers: [AttemptController],
  providers: [AttemptService],
})
export class AttemptModule {}
