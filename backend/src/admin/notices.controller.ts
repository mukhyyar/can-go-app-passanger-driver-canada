import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IsIn, IsISO8601, IsString, MaxLength } from 'class-validator';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AdminNoticesService,
  NOTICE_KINDS,
  type NoticeKind,
} from './notices.service';

class ReadNoticeDto {
  @IsIn(NOTICE_KINDS)
  kind!: NoticeKind;

  @IsString()
  @MaxLength(64)
  id!: string;
}

class ReadAllNoticesDto {
  @IsISO8601()
  before!: string;
}

/** Any signed-in admin; the service limits each kind to its own permission. */
@Controller('admin/notices')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminNoticesController {
  constructor(private readonly notices: AdminNoticesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.notices.list(user);
  }

  @Post('read')
  read(@CurrentUser() user: AuthUser, @Body() dto: ReadNoticeDto) {
    return this.notices.markRead(user, dto.kind, dto.id);
  }

  @Post('read-all')
  readAll(@CurrentUser() user: AuthUser, @Body() dto: ReadAllNoticesDto) {
    return this.notices.markAllRead(user, new Date(dto.before));
  }
}
