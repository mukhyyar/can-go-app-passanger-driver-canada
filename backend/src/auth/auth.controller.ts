import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { UserRole } from '@prisma/client';
import { AuthService } from './auth.service';
import {
  AdminTotpDisableDto,
  AdminChangePasswordDto,
  AdminTotpEnableDto,
  ConsumeImpersonationDto,
  LoginDto,
  LogoutDto,
  OAuthAppleDto,
  OAuthGoogleDto,
  OAuthLinkPhoneDto,
  OtpSendDto,
  OtpVerifyDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
  RefreshDto,
  RegisterDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { Roles } from './decorators/roles.decorator';
import {
  CurrentUser,
  type AuthUser,
} from './decorators/current-user.decorator';

const ANDROID_APPLE_PACKAGES: Record<string, string> = {
  passenger: 'com.canride.passenger',
  driver: 'com.canride.driver',
};

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('oauth/config')
  oauthConfig() {
    return this.auth.oauthConfig();
  }

  @Post('oauth/google')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  oauthGoogle(
    @Body() dto: OAuthGoogleDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.oauthGoogle(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('oauth/apple')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  oauthApple(
    @Body() dto: OAuthAppleDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.oauthApple(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  /**
   * Relays Apple's `form_post` OAuth callback back into the Android app via
   * Chrome Custom Tabs `intent://` deep link. Reads `req.body` directly because
   * global `ValidationPipe({ forbidNonWhitelisted: true })` would reject Apple's fields.
   */
  @Post('oauth/apple/callback/:app')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  oauthAppleAndroidCallback(
    @Param('app') app: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const pkg = ANDROID_APPLE_PACKAGES[app];
    if (!pkg) {
      throw new BadRequestException('Unsupported app target');
    }
    const params = new URLSearchParams();
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(rawBody)) {
      if (typeof value === 'string') {
        params.append(key, value);
      } else if (value != null && typeof value === 'object') {
        params.append(key, JSON.stringify(value));
      }
    }
    const intentUrl = `intent://callback?${params.toString()}#Intent;package=${pkg};scheme=signinwithapple;end`;
    return res.redirect(307, intentUrl);
  }

  @Post('oauth/link-phone')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  linkOAuthPhone(@Body() dto: OAuthLinkPhoneDto) {
    return this.auth.linkOAuthPhone(dto);
  }

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  register(
    @Body() dto: RegisterDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.register(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  login(
    @Body() dto: LoginDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.login(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('otp/send')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  sendOtp(@Body() dto: OtpSendDto) {
    return this.auth.sendOtp(dto);
  }

  @Post('otp/verify')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  verifyOtp(
    @Body() dto: OtpVerifyDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.verifyOtp(dto, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('refresh')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  refresh(
    @Body() dto: RefreshDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.refresh(dto.refreshToken, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  logout(@CurrentUser() user: AuthUser, @Body() dto: LogoutDto) {
    return this.auth.logout(user.id, dto.refreshToken);
  }

  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  logoutAll(@CurrentUser() user: AuthUser) {
    return this.auth.logoutAll(user.id);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id, user);
  }

  @Get('me/avatar')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, max-age=300')
  async getAvatar(@CurrentUser() user: AuthUser): Promise<StreamableFile> {
    const file = await this.auth.getAvatarContent(user.id);
    return new StreamableFile(file.body, {
      type: file.contentType,
      disposition: 'inline; filename="avatar"',
    });
  }

  @Post('me/avatar')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  uploadAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        code: 'INVALID_IMAGE',
        message: 'file required',
      });
    }
    return this.auth.uploadAvatar(user.id, {
      buffer: file.buffer,
      mimetype: file.mimetype,
      originalname: file.originalname,
    });
  }

  @Delete('me/avatar')
  @UseGuards(JwtAuthGuard)
  deleteAvatar(@CurrentUser() user: AuthUser) {
    return this.auth.deleteAvatar(user.id);
  }

  @Post('impersonation/consume')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  consumeImpersonation(
    @Body() dto: ConsumeImpersonationDto,
    @Req() req: { ip?: string; headers: Record<string, string> },
  ) {
    return this.auth.consumeImpersonation(dto.token, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      asRole: dto.asRole,
    });
  }

  @Post('impersonation/end')
  @UseGuards(JwtAuthGuard)
  endImpersonation(@CurrentUser() user: AuthUser) {
    return this.auth.endImpersonation(user);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  sessions(@CurrentUser() user: AuthUser) {
    return this.auth.listSessions(user.id);
  }

  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  revokeSession(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.auth.revokeSession(user.id, id);
  }

  @Post('password-reset/request')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  passwordResetRequest(@Body() dto: PasswordResetRequestDto) {
    return this.auth.requestPasswordReset(dto);
  }

  @Post('password-reset/confirm')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  passwordResetConfirm(@Body() dto: PasswordResetConfirmDto) {
    return this.auth.confirmPasswordReset(dto);
  }

  @Post('admin/change-password')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  changeAdminPassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: AdminChangePasswordDto,
  ) {
    return this.auth.changeAdminPassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  @Post('admin/2fa/setup')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  adminTotpSetup(@CurrentUser() user: AuthUser) {
    return this.auth.adminTotpSetup(user.id);
  }

  @Post('admin/2fa/enable')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  adminTotpEnable(
    @CurrentUser() user: AuthUser,
    @Body() dto: AdminTotpEnableDto,
  ) {
    return this.auth.adminTotpEnable(user.id, dto);
  }

  @Post('admin/2fa/disable')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  adminTotpDisable(
    @CurrentUser() user: AuthUser,
    @Body() dto: AdminTotpDisableDto,
  ) {
    return this.auth.adminTotpDisable(user.id, dto);
  }
}
