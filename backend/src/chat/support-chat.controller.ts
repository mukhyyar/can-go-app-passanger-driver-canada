import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IsString, MaxLength, MinLength } from 'class-validator';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  SupportChatService,
  type SupportChatRole,
} from './support-chat.service';

const ChatRole = { DRIVER: 'DRIVER', PASSENGER: 'PASSENGER' } as const;

class SupportReplyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  body!: string;
}

@Controller('admin/support-chats')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class SupportChatController {
  constructor(private readonly chats: SupportChatService) {}

  @Get()
  @RequirePermission('chat.view')
  list(
    @Query('role', new ParseEnumPipe(ChatRole, { optional: true }))
    role?: SupportChatRole,
    @Query('waiting') waiting?: string,
    @Query('q') q?: string,
  ) {
    return this.chats.list({ role, waiting: waiting === '1', q });
  }

  @Get('people')
  @RequirePermission('chat.reply')
  people(
    @Query('q') q?: string,
    @Query('role', new ParseEnumPipe(ChatRole, { optional: true }))
    role?: SupportChatRole,
  ) {
    return this.chats.people(q ?? '', role);
  }

  @Get(':role/:userId')
  @RequirePermission('chat.view')
  conversation(
    @Param('role', new ParseEnumPipe(ChatRole)) role: SupportChatRole,
    @Param('userId') userId: string,
  ) {
    return this.chats.conversation(userId, role);
  }

  @Post(':role/:userId')
  @RequirePermission('chat.reply')
  reply(
    @CurrentUser() user: AuthUser,
    @Param('role', new ParseEnumPipe(ChatRole)) role: SupportChatRole,
    @Param('userId') userId: string,
    @Body() dto: SupportReplyDto,
  ) {
    return this.chats.reply(user.id, userId, role, dto.body);
  }
}
