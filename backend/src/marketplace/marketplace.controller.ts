import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { MarketplaceService } from './marketplace.service';
import { PricingService } from './pricing.service';
import { CancellationPolicyService } from './cancellation-policy.service';
import { DriverCancellationService } from './driver-cancellation.service';
import {
  AddRideTipDto,
  CheckPromoDto,
  ConfirmPaymentDto,
  CreateChangeRequestDto,
  CreateOfferDto,
  CreatePaymentIntentDto,
  CreateRideDto,
  PaymentQuoteDto,
  PayLostItemFeeDto,
  PricingQuoteDto,
  ReportRideDto,
  ResolveLostItemDto,
  RespondLostItemDto,
  SelectOfferDto,
  SetLostItemPickupLocationDto,
  UpdateOfferDto,
  UpdateRideDto,
  ValidateBookDto,
} from './dto/marketplace.dto';

@Controller()
export class MarketplaceController {
  constructor(
    private readonly marketplace: MarketplaceService,
    private readonly pricing: PricingService,
    @Optional() private readonly cancellationPolicy?: CancellationPolicyService,
    @Optional() private readonly driverCancellation?: DriverCancellationService,
  ) {}

  @Get('marketplace/cancellation-policy')
  cancellationPolicyPublic(@Query('serviceType') serviceType?: string) {
    return this.cancellationPolicy
      ? this.cancellationPolicy.getPublicPolicy(serviceType)
      : { code: 'STANDARD', title: 'Cancellation Terms', tiers: [] };
  }

  @Get('marketplace/driver-cancellation-reasons')
  driverCancellationReasons() {
    return this.driverCancellation
      ? this.driverCancellation.getActiveReasons()
      : [];
  }

  @Get('marketplace/vehicle-categories')
  vehicleCategories() {
    return this.pricing.listActiveVehicleCategories();
  }

  @Post('pricing/quote')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  quote(@Body() dto: PricingQuoteDto) {
    return this.pricing.quote(dto);
  }

  @Post('promos/check')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  checkPromo(@Body() dto: CheckPromoDto) {
    return this.marketplace.checkPromo(dto.code, dto.serviceType);
  }

  @Post('rides')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  createRide(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateRideDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.createRide(user.id, dto, idempotencyKey, req.ip);
  }

  @Get('rides')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  listRides(@CurrentUser() user: AuthUser) {
    return this.marketplace.listPassengerRides(user.id);
  }

  @Get('rides/:id')
  @UseGuards(JwtAuthGuard)
  getRide(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketplace.getRideForActor(user.id, id);
  }

  @Patch('rides/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  updateRide(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateRideDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.updateRide(user.id, id, dto, req.ip);
  }

  @Post('rides/:id/view')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  recordView(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketplace.recordRideView(user.id, id);
  }

  @Get('rides/:id/cancellation-quote')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  cancellationQuote(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketplace.getCancellationQuote(user.id, id);
  }

  @Post('rides/:id/cancel')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.cancelRide(user.id, id, req.ip);
  }

  @Post('rides/:id/attempt-replacement')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER, UserRole.ADMIN, UserRole.SUPER_ADMIN)
  attemptReplacement(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.attemptReplacement(user.id, id, req.ip);
  }

  @Post('rides/:id/provider-no-show-cancel')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER, UserRole.ADMIN, UserRole.SUPER_ADMIN)
  cancelProviderNoShow(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.cancelProviderNoShow(user.id, id, req.ip);
  }

  @Post('rides/:id/change-requests')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  createChangeRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateChangeRequestDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.createChangeRequest(user.id, id, dto, req.ip);
  }

  @Post('rides/:id/reports')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  reportRide(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReportRideDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.reportRide(user.id, id, dto, req.ip);
  }

  @Post('rides/:id/select-offer')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  selectOffer(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: SelectOfferDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.selectOffer(user.id, id, body.offerId, req.ip);
  }

  @Post('rides/:id/validate-book')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  validateBook(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ValidateBookDto,
  ) {
    return this.marketplace.validateBook(user.id, id, body.offerId);
  }

  @Get('rides/:id/offers/:offerId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  getOfferDetail(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('offerId') offerId: string,
  ) {
    return this.marketplace.getOfferDetail(user.id, id, offerId);
  }

  @Get('rides/:id/offers/:offerId/photos/:documentId/content')
  async getOfferVehiclePhoto(
    @Param('id') id: string,
    @Param('offerId') offerId: string,
    @Param('documentId') documentId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.marketplace.getOfferVehiclePhotoContent(
      null,
      id,
      offerId,
      documentId,
    );
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${file.filename.replace(/"/g, '')}"`,
    );
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.body);
  }

  @Get('rides/:id/payment-status')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  paymentStatus(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketplace.getPaymentStatus(user.id, id);
  }

  @Get('driver/requests')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  driverRequests(@CurrentUser() user: AuthUser) {
    return this.marketplace.listOpenRequests(user.id);
  }

  @Get('driver/schedule')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  driverSchedule(@CurrentUser() user: AuthUser) {
    return this.marketplace.listDriverRides(user.id);
  }

  @Get('driver/requests/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  driverRequestDetail(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketplace.getDriverRequest(user.id, id);
  }

  @Post('driver/requests/:id/skip')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  skipRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.skipRequest(user.id, id, req.ip);
  }

  @Post('rides/:id/offers')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  createOffer(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateOfferDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.createOffer(
      user.id,
      id,
      {
        ...dto,
        idempotencyKey: dto.idempotencyKey ?? idempotencyKey,
      },
      req.ip,
    );
  }

  @Patch('rides/:id/offers/:offerId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  updateOffer(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('offerId') offerId: string,
    @Body() dto: UpdateOfferDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.updateOffer(
      user.id,
      id,
      offerId,
      {
        ...dto,
        idempotencyKey: dto.idempotencyKey ?? idempotencyKey,
      },
      req.ip,
    );
  }

  @Post('offers/:offerId/withdraw')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  withdrawOffer(
    @CurrentUser() user: AuthUser,
    @Param('offerId') offerId: string,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.withdrawOffer(user.id, offerId, req.ip);
  }

  @Get('offers/:offerId/reviews')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  listOfferReviews(
    @CurrentUser() user: AuthUser,
    @Param('offerId') offerId: string,
    @Query('cursor') cursor?: string,
    @Query('take') take?: string,
  ) {
    return this.marketplace.listOfferReviews(user.id, offerId, {
      cursor,
      take: take != null ? Number(take) : undefined,
    });
  }

  @Post('payments/quote')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  paymentQuote(@CurrentUser() user: AuthUser, @Body() dto: PaymentQuoteDto) {
    return this.marketplace.getPaymentQuote(user.id, dto);
  }

  @Post('payments/intents')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  createIntent(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePaymentIntentDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.createPaymentIntent(user.id, dto, req.ip);
  }

  /** Reconcile PaymentSheet success with provider (does not rely on webhook alone). */
  @Post('payments/confirm')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  confirmPayment(
    @CurrentUser() user: AuthUser,
    @Body() dto: ConfirmPaymentDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.confirmPayment(user.id, dto, req.ip);
  }

  @Post('rides/:id/tip')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  addTip(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AddRideTipDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.addTipToRide(user.id, id, dto, req.ip);
  }

  @Post('rides/:rideId/lost-item/respond')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.DRIVER)
  respondLostItem(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Body() dto: RespondLostItemDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.respondToLostItem(user.id, rideId, dto, req.ip);
  }

  @Post('rides/:rideId/lost-item/returned')
  @UseGuards(JwtAuthGuard)
  resolveLostItem(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Body() dto: ResolveLostItemDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.markLostItemReturned(user.id, rideId, dto, req.ip);
  }

  @Post('rides/:rideId/lost-item/pickup-location')
  @UseGuards(JwtAuthGuard)
  setLostItemPickupLocation(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Body() dto: SetLostItemPickupLocationDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.setLostItemPickupLocation(
      user.id,
      rideId,
      dto,
      req.ip,
    );
  }

  @Post('rides/:rideId/lost-item/pay-fee')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.PASSENGER, UserRole.DRIVER)
  payLostItemFee(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Body() dto: PayLostItemFeeDto,
    @Req() req: { ip?: string },
  ) {
    return this.marketplace.payLostItemReturnFee(user.id, rideId, dto, req.ip);
  }

  @Post('payments/webhooks/:provider')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  webhook(
    @Param('provider') provider: string,
    @Req()
    req: {
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
      rawBody?: Buffer;
    },
  ) {
    const raw =
      req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    return this.marketplace.handlePaymentWebhook(provider, req.headers, raw);
  }
}
