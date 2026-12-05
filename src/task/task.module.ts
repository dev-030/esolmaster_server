import { Module } from '@nestjs/common';
import { TaskService } from './task.service';
import { TaskController } from './task.controller';
import { PrismaModule } from 'src/database/prisma.module';
import { AuthModule } from 'src/auth/auth.module';
import { GuardModule } from 'src/guards/guard.module';
import { UploadModule } from 'src/upload/upload.module';
import { OpenAIService } from './openai.service';
import { TtsService } from './tts.service';

@Module({
  imports: [PrismaModule, AuthModule, GuardModule,UploadModule],
  controllers: [TaskController],
  providers: [TaskService, OpenAIService, TtsService],
})
export class TaskModule {}
