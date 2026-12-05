import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/database/prisma.module';
import { UploadModule } from 'src/upload/upload.module';
import { MockGradingService } from './mock-grading.service';
import { MockTestController } from './mock-test.controller';
import { MockTestService } from './mock-test.service';

@Module({
  imports: [PrismaModule, UploadModule],
  controllers: [MockTestController],
  providers: [MockTestService, MockGradingService],
  exports: [MockGradingService],
})
export class MockTestModule {}
