import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminTeamService } from './team.service';

class TeamMemberDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  roleId!: string;
}

class TeamRoleDto {
  @IsString()
  roleId!: string;
}

@Controller('admin/team')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class AdminTeamController {
  constructor(private readonly team: AdminTeamService) {}

  @Get()
  list() {
    return this.team.list();
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: TeamMemberDto) {
    return this.team.create(user.id, dto);
  }

  @Patch(':id/role')
  setRole(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: TeamRoleDto,
  ) {
    return this.team.setRole(user.id, id, dto.roleId);
  }

  @Post(':id/deactivate')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.team.setActive(user.id, id, false);
  }

  @Post(':id/reactivate')
  reactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.team.setActive(user.id, id, true);
  }

  @Post(':id/reset-password')
  resetPassword(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.team.resetPassword(user.id, id);
  }

  @Post(':id/reset-2fa')
  resetTwoFactor(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.team.resetTwoFactor(user.id, id);
  }

  @Post(':id/sign-out')
  signOut(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.team.signOut(user.id, id);
  }
}
