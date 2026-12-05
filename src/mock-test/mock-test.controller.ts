import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Delete,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Roles } from 'src/decorator/role.decorator';
import { RolesGuard } from 'src/guards/role.guard';
import {
  CreateMockTestDto,
  PreviewMockResultDto,
  SaveMockTestAnswerDto,
  UpdateMockTestDto,
} from './dto/mock-test.dto';
import { MockTestService } from './mock-test.service';

@Controller('mock-tests')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class MockTestController {
  constructor(private readonly service: MockTestService) {}

  // ---- Admin builder -------------------------------------------------------

  @Get()
  @Roles(['admin'])
  list() {
    return this.service.list();
  }

  @Post('images')
  @Roles(['admin'])
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
      fileFilter: (_req, file, cb) =>
        /^image\/(jpeg|png|gif|webp)$/.test(file.mimetype)
          ? cb(null, true)
          : cb(new BadRequestException('Only JPG, PNG, GIF or WebP pictures can be uploaded'), false),
    }),
  )
  uploadImage(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose a picture to upload');
    return this.service.uploadImage(file);
  }

  @Post('audio')
  @Roles(['admin'])
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 40 * 1024 * 1024, files: 1 } }))
  uploadAudio(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose audio to upload');
    return this.service.uploadAudio(file);
  }

  // Marks a builder preview with the learner marking rules. Saves nothing; writing and speaking are not AI-marked.
  @Post('preview-result')
  @Roles(['admin'])
  previewResult(@Body() dto: PreviewMockResultDto) {
    return this.service.previewResult(dto);
  }

  @Get('activities')
  @Roles(['admin'])
  activities(@Query('skill') skill?: string) {
    return this.service.activities(skill);
  }

  // ---- Learner routes ------------------------------------------------------

  @Get('published')
  @Roles(['student'])
  published() {
    return this.service.published();
  }

  @Get('attempts/:id')
  @Roles(['student', 'admin'])
  getAttempt(@Param('id') id: string, @Req() req: any) {
    return this.service.getAttempt(id, req.user);
  }

  @Post('attempts/:id/answer')
  @Roles(['student'])
  saveAnswer(
    @Param('id') id: string,
    @Body() dto: SaveMockTestAnswerDto,
    @Req() req: any,
  ) {
    return this.service.saveAnswer(id, req.user.sub, dto);
  }

  @Post('attempts/:id/speaking')
  @Roles(['student'])
  @UseInterceptors(
    FileInterceptor('audio', {
      // Held in memory and sent straight to Gemini; 16 kHz mono WAV is about 2 MB a minute.
      limits: { fileSize: 12 * 1024 * 1024, files: 1 },
      fileFilter: (_req, file, cb) =>
        ['audio/wav', 'audio/x-wav', 'audio/wave'].includes(file.mimetype)
          ? cb(null, true)
          : cb(new BadRequestException('Recordings must be WAV audio'), false),
    }),
  )
  saveSpeakingAudio(
    @Param('id') id: string,
    @Body('sectionId') sectionId: string,
    @Body('questionId') questionId: string | undefined,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: any,
  ) {
    return this.service.saveSpeakingAudio(
      id,
      req.user.sub,
      sectionId,
      file,
      questionId,
    );
  }

  @Post('attempts/:id/submit')
  @Roles(['student'])
  submit(@Param('id') id: string, @Req() req: any) {
    return this.service.submit(id, req.user.sub);
  }

  @Post(':id/start')
  @Roles(['student'])
  start(@Param('id') id: string, @Req() req: any) {
    return this.service.startAttempt(id, req.user.sub);
  }

  // ---- Admin builder detail ------------------------------------------------

  @Get(':id')
  @Roles(['admin'])
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post()
  @Roles(['admin'])
  create(@Body() dto: CreateMockTestDto, @Req() req: any) {
    return this.service.create(dto, req.user.sub);
  }

  @Patch(':id/publish')
  @Roles(['admin'])
  publish(@Param('id') id: string) {
    return this.service.publish(id);
  }

  @Patch(':id/unpublish')
  @Roles(['admin'])
  unpublish(@Param('id') id: string) {
    return this.service.unpublish(id);
  }

  @Delete(':id')
  @Roles(['admin'])
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Patch(':id/archive')
  @Roles(['admin'])
  archive(@Param('id') id: string) {
    return this.service.setArchived(id, true);
  }

  @Patch(':id/restore')
  @Roles(['admin'])
  restore(@Param('id') id: string) {
    return this.service.setArchived(id, false);
  }

  @Patch(':id')
  @Roles(['admin'])
  update(@Param('id') id: string, @Body() dto: UpdateMockTestDto) {
    return this.service.update(id, dto);
  }
}
