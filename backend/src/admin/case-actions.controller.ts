import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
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
  CASE_ACTIONS,
  CaseActionsService,
  type CaseActionType,
} from './case-actions.service';

class CaseActionDto {
  @IsIn(CASE_ACTIONS)
  type!: CaseActionType;

  @IsString()
  @MinLength(4)
  @MaxLength(1000)
  reason!: string;

  /** Suspension length, or days the driver has to explain. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

@Controller('admin/cases/:id')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class CaseActionsController {
  constructor(private readonly actions: CaseActionsService) {}

  @Get('history')
  @RequirePermission('cases.view')
  history(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.actions.history(user, id);
  }

  /** The service also checks the permission of the chosen action. */
  @Post('actions')
  @RequirePermission('cases.manage')
  act(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CaseActionDto,
    @Req() req: { ip?: string },
  ) {
    return this.actions.act(user, id, dto, req.ip);
  }
}
