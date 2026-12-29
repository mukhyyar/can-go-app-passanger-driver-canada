import { Readable } from 'node:stream';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UseGuards,
  Optional,
  UseInterceptors,
} from '@nestjs/common';
import { UserRole, SupportCaseStatus, SupportCaseType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { AdminOpsService } from './admin.service';
import { AdminRbacService } from './rbac.service';
import { ReportsService, type ReportQuery } from './reports.service';
import { MoneyRedactionInterceptor } from './money-redaction';
import { TemporaryAccessService } from '../auth/temporary-access.service';
import { DriverWalletService } from '../wallet/driver-wallet.service';
import { CancellationPolicyService } from '../marketplace/cancellation-policy.service';
import { OFFERED_SERVICE_TYPES } from '../marketplace/offered-services';
import { WaitingTimeService } from '../marketplace/waiting-time.service';
import { DriverCancellationService } from '../marketplace/driver-cancellation.service';
import {
  AdminCreateUserDto,
  BroadcastDto,
  PatchPromoDto,
  BulkSuspendDto,
  CaseCreateDto,
  FareRuleDto,
  TemporaryAccessDto,
  RefundDto,
  ResetPasswordDto,
  ReviewPayoutDetailsDto,
  SuspendDto,
  UserArchiveDto,
  UserNoteDto,
  UserTagDto,
  WalletAdjustDto,
  WalletBulkReleaseDto,
  WalletReleaseDto,
  AdminCreateZoneDto,
  AdminUpdateZoneDto,
  UpdateCancellationPolicyTierDto,
  SimulateCancellationDto,
  WaitingTimeDto,
  OverrideCancellationJustificationDto,
  IssueDriverWarningDto,
  UpdateProviderReasonDto,
  TerminateDriverDto,
} from './admin.dto';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminOpsController {
  constructor(
    private readonly ops: AdminOpsService,
    private readonly rbac: AdminRbacService,
    private readonly wallet: DriverWalletService,
    private readonly reports: ReportsService,
    @Optional()
    private readonly cancellationPolicyService?: CancellationPolicyService,
    @Optional()
    private readonly driverCancellationService?: DriverCancellationService,
    @Optional()
    private readonly temporaryAccess?: TemporaryAccessService,
    @Optional()
    private readonly waiting?: WaitingTimeService,
  ) {}

  private assertOffered(serviceType: string) {
    if (!OFFERED_SERVICE_TYPES.includes(serviceType)) {
      throw new BadRequestException('Unknown service');
    }
  }

  @Get('dashboard/kpis')
  @UseInterceptors(MoneyRedactionInterceptor)
  @RequirePermission('dashboard.view')
  kpis(
    @Query('range') range?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.ops.dashboardKpis(range ?? '30d', from, to);
  }

  @Get('dashboard/series')
  @UseInterceptors(MoneyRedactionInterceptor)
  @RequirePermission('dashboard.view')
  series(
    @Query('metric') metric?: string,
    @Query('range') range?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.ops.dashboardSeries(
      metric ?? 'overview',
      range ?? '30d',
      from,
      to,
    );
  }

  @Get('search')
  @RequirePermission('search.view')
  search(@Query('q') q?: string) {
    return this.ops.search(q ?? '');
  }

  @Get('users/stats')
  @RequirePermission('users.view')
  userStats() {
    return this.ops.userStats();
  }

  @Get('users')
  @RequirePermission('users.view')
  users(
    @Query('role') role?: string,
    @Query('q') q?: string,
    @Query('suspended') suspended?: string,
    @Query('status') status?: string,
    @Query('kyc') kyc?: string,
    @Query('phoneVerified') phoneVerified?: string,
    @Query('watchlisted') watchlisted?: string,
    @Query('vip') vip?: string,
    @Query('hasOpenCase') hasOpenCase?: string,
    @Query('stripeTest') stripeTest?: string,
    @Query('registeredFrom') registeredFrom?: string,
    @Query('registeredTo') registeredTo?: string,
    @Query('lastActiveFrom') lastActiveFrom?: string,
    @Query('lastActiveTo') lastActiveTo?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('sort') sort?: string,
    @Query('order') order?: string,
  ) {
    return this.ops.listUsers({
      role,
      q,
      suspended,
      status,
      kyc,
      phoneVerified,
      watchlisted,
      vip,
      hasOpenCase,
      stripeTest,
      registeredFrom,
      registeredTo,
      lastActiveFrom,
      lastActiveTo,
      page: page != null && page !== '' ? Number(page) : undefined,
      pageSize:
        pageSize != null && pageSize !== '' ? Number(pageSize) : undefined,
      sort,
      order,
    });
  }

  @Post('users')
  @RequirePermission('users.create')
  createUser(
    @CurrentUser() admin: AuthUser,
    @Body() dto: AdminCreateUserDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.createUser(admin.id, dto, req.ip);
  }

  @Post('users/bulk-suspend')
  @RequirePermission('users.suspend')
  bulkSuspend(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkSuspendDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.bulkSetSuspended(
      user.id,
      dto.userIds,
      dto.isSuspended,
      dto.reason,
      req.ip,
      dto.notify,
    );
  }

  @Get('users/:id/360')
  @RequirePermission('users.view')
  user360(@Param('id') id: string) {
    return this.ops.user360(id);
  }

  @Get('users/:id/avatar')
  @RequirePermission('users.view')
  @Header('Cache-Control', 'private, max-age=300')
  async userAvatar(@Param('id') id: string): Promise<StreamableFile> {
    const file = await this.ops.getUserAvatarContent(id);
    return new StreamableFile(file.body, {
      type: file.contentType,
      disposition: 'inline; filename="avatar"',
    });
  }

  @Post('users/:id/suspend')
  @RequirePermission('users.suspend')
  suspend(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SuspendDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.setSuspended(
      user.id,
      id,
      dto.isSuspended,
      dto.reason,
      req.ip,
      dto.notify,
    );
  }

  @Post('users/:id/reset-password')
  @RequirePermission('users.reset_password')
  resetPassword(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ResetPasswordDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.resetUserPassword(user.id, id, dto, req.ip);
  }

  @Get('users/:id/lifecycle')
  @RequirePermission('users.view')
  userLifecycle(@Param('id') id: string) {
    return this.ops.getUserLifecycleImpact(id);
  }

  @Post('users/:id/archive')
  @RequirePermission('users.archive')
  archiveUser(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UserArchiveDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.archiveUser(user.id, id, dto, req.ip);
  }

  @Get('users/:id/impersonations')
  @RequirePermission('users.impersonate')
  listImpersonations(@Param('id') id: string) {
    return this.ops.listImpersonations(id);
  }

  @Post('impersonations/:sessionId/revoke')
  @RequirePermission('users.impersonate')
  revokeImpersonation(
    @CurrentUser() user: AuthUser,
    @Param('sessionId') sessionId: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.revokeImpersonation(user.id, sessionId, req.ip);
  }

  @Get('users/:id/notes')
  @RequirePermission('users.view')
  userNotes(@Param('id') id: string) {
    return this.ops.listUserNotes(id);
  }

  @Post('users/:id/notes')
  @RequirePermission('users.edit')
  addUserNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UserNoteDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.addUserNote(user.id, id, dto, req.ip);
  }

  @Get('users/:id/tags')
  @RequirePermission('users.view')
  userTags(@Param('id') id: string) {
    return this.ops.listUserTags(id);
  }

  @Post('users/:id/tags')
  @RequirePermission('users.edit')
  addUserTag(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UserTagDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.assignUserTag(user.id, id, dto, req.ip);
  }

  @Delete('users/:id/tags/:tagId')
  @RequirePermission('users.edit')
  removeUserTag(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('tagId') tagId: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.removeUserTag(user.id, id, tagId, req.ip);
  }

  @Get('users/:id/temporary-access')
  @RequirePermission('users.impersonate')
  listTemporaryAccess(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.temporaryAccess!.list(user.id, id);
  }

  @Post('users/:id/temporary-access')
  @RequirePermission('users.impersonate')
  createTemporaryAccess(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: TemporaryAccessDto,
    @Req() req: { ip?: string },
  ) {
    return this.temporaryAccess!.create(user.id, id, dto, { ip: req.ip });
  }

  @Post('users/temporary-access/:grantId/revoke')
  @RequirePermission('users.impersonate')
  revokeTemporaryAccess(
    @CurrentUser() user: AuthUser,
    @Param('grantId') grantId: string,
    @Req() req: { ip?: string },
  ) {
    return this.temporaryAccess!.revoke(user.id, grantId, { ip: req.ip });
  }

  @Get('drivers')
  @RequirePermission('drivers.view')
  drivers() {
    return this.ops.listDrivers();
  }

  @Get('passengers')
  @RequirePermission('users.view')
  passengers() {
    return this.ops.listPassengers();
  }

  @Get('vehicles')
  @RequirePermission('vehicles.view')
  vehicles() {
    return this.ops.listVehicles();
  }

  @Patch('vehicles/:id')
  @RequirePermission('kyc.approve')
  updateVehicleStatus(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body()
    body: {
      approvalStatus?: string;
      inspectionStatus?: string;
      isActive?: boolean;
    },
    @Req() req: { ip?: string },
  ) {
    return this.ops.updateVehicleStatus(user.id, id, body, req.ip);
  }

  @Get('vip-requests')
  @RequirePermission('users.vip')
  vipRequests() {
    return this.ops.listVipRequests();
  }

  @Get('rides')
  @RequirePermission('rides.view')
  rides(
    @Query('status') status?: string,
    @Query('bucket') bucket?: string,
    @Query('serviceType') serviceType?: string,
    @Query('q') q?: string,
  ) {
    return this.ops.listRides({ status, bucket, serviceType, q });
  }

  @Get('rides/:id')
  @RequirePermission('rides.view')
  ride(@Param('id') id: string) {
    return this.ops.getRide(id);
  }

  @Get('offers')
  @RequirePermission('offers.view')
  offers() {
    return this.ops.listOffers();
  }

  @Get('ops/map')
  @RequirePermission('map.view')
  map() {
    return this.ops.opsMap();
  }

  @Get('finance/overview')
  @RequirePermission('finance.view')
  finance(@Query('range') range?: string) {
    return this.ops.financeOverview(range ?? 'all');
  }

  @Get('finance/commission')
  @RequirePermission('finance.view')
  financeCommission(@Query('range') range?: string) {
    return this.ops.financeCommission(range ?? 'all');
  }

  @Get('finance/reconciliation')
  @RequirePermission('finance.view')
  financeReconciliation(@Query('range') range?: string) {
    return this.ops.financeReconciliation(range ?? 'all');
  }

  @Post('finance/reconcile-wallets')
  @RequirePermission('finance.wallet_manage')
  reconcileFinanceWallets(
    @CurrentUser() user: AuthUser,
    @Req() req: { ip?: string },
  ) {
    return this.ops.reconcileAllWallets(user.id, req.ip);
  }

  @Get('payments')
  @RequirePermission('payments.view')
  payments(@Query('status') status?: string) {
    return this.ops.listPayments(status);
  }

  @Get('payments/:id')
  @RequirePermission('payments.view')
  payment(@Param('id') id: string) {
    return this.ops.getPayment(id);
  }

  @Post('payments/:id/refund')
  @RequirePermission('payments.refund')
  refund(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RefundDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.issueRefund(user.id, id, dto, req.ip);
  }

  @Get('refunds')
  @RequirePermission('payments.view')
  refunds() {
    return this.ops.listRefunds();
  }

  @Get('earnings')
  @RequirePermission('finance.view')
  earnings(@Query('range') range?: string) {
    return this.ops.earnings(range ?? 'all');
  }

  /** Queue of driver bank / payout details awaiting (or already) reviewed. */
  @Get('payout-reviews')
  @RequirePermission('finance.payout_review')
  payoutReviews(@Query('status') status?: string) {
    return this.ops.listPayoutReviews(status);
  }

  @Get('users/:id/payout-details')
  @RequirePermission('finance.payout_review')
  userPayoutDetails(@Param('id') id: string) {
    return this.ops.getPayoutDetailsForUser(id);
  }

  @Post('users/:id/payout-details/review')
  @RequirePermission('finance.payout_review')
  reviewPayoutDetails(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewPayoutDetailsDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.reviewPayoutDetails(user.id, id, dto, req.ip);
  }

  @Get('wallet/entries')
  @RequirePermission('finance.view')
  walletEntries(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('driverId') driverId?: string,
    @Query('holdOnly') holdOnly?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.adminListEntries({
      status,
      type,
      driverId,
      holdOnly: holdOnly === '1' || holdOnly === 'true',
      cursor,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get('wallet/drivers')
  @RequirePermission('finance.view')
  walletDrivers(@Query('reconcile') reconcile?: string) {
    return this.wallet.adminListDriverWallets({
      reconcile: reconcile !== 'false',
    });
  }

  @Get('wallet/drivers/:driverId')
  @RequirePermission('finance.view')
  walletDriver(@Param('driverId') driverId: string) {
    return this.wallet.adminGetDriverWallet(driverId);
  }

  @Post('wallet/entries/:id/release')
  @RequirePermission('finance.wallet_manage')
  releaseWalletEntry(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: WalletReleaseDto,
  ) {
    return this.wallet.adminReleaseEntry(id, user.id, dto.reason);
  }

  @Post('wallet/entries/release-bulk')
  @RequirePermission('finance.wallet_manage')
  releaseWalletEntriesBulk(
    @CurrentUser() user: AuthUser,
    @Body() dto: WalletBulkReleaseDto,
  ) {
    return this.wallet.adminReleaseEntries(dto.entryIds, user.id, dto.reason);
  }

  @Post('wallet/drivers/:driverId/release-pending')
  @RequirePermission('finance.wallet_manage')
  releaseDriverPending(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Body() dto: WalletReleaseDto,
  ) {
    return this.wallet.adminReleaseAllPendingForDriver(
      driverId,
      user.id,
      dto.reason,
    );
  }

  @Post('wallet/drivers/:driverId/adjust')
  @RequirePermission('finance.wallet_manage')
  adjustWallet(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Body() dto: WalletAdjustDto,
  ) {
    return this.wallet.adminAdjustBalance(driverId, user.id, {
      amount: dto.amount,
      direction: dto.direction,
      reason: dto.reason,
      currency: dto.currency,
    });
  }

  @Get('fare-rules')
  @RequirePermission('pricing.view')
  fareRules() {
    return this.ops.listFareRules();
  }

  @Put('fare-rules')
  @RequirePermission('pricing.edit')
  createFare(
    @CurrentUser() user: AuthUser,
    @Body() dto: FareRuleDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.upsertFareRule(user.id, undefined, dto, req.ip);
  }

  @Put('fare-rules/:id')
  @RequirePermission('pricing.edit')
  updateFare(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: FareRuleDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.upsertFareRule(user.id, id, dto, req.ip);
  }

  @Delete('fare-rules/:id')
  @RequirePermission('pricing.edit')
  deleteFare(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.deleteFareRule(user.id, id, req.ip);
  }

  @Get('vehicle-categories')
  @RequirePermission('pricing.view')
  vehicleCategories() {
    return this.ops.listVehicleCategories();
  }

  @Post('vehicle-categories')
  @RequirePermission('pricing.edit')
  createVehicleCategory(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
    @Req() req: { ip?: string },
  ) {
    return this.ops.upsertVehicleCategory(
      user.id,
      undefined,
      body as never,
      req.ip,
    );
  }

  @Put('vehicle-categories/:id')
  @RequirePermission('pricing.edit')
  updateVehicleCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: { ip?: string },
  ) {
    return this.ops.upsertVehicleCategory(user.id, id, body as never, req.ip);
  }

  @Delete('vehicle-categories/:id')
  @RequirePermission('pricing.edit')
  deleteVehicleCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.deleteVehicleCategory(user.id, id, req.ip);
  }

  @Get('cancellation-policy')
  @RequirePermission('pricing.view')
  cancellationPolicy() {
    return this.cancellationPolicyService
      ? this.cancellationPolicyService.listTiers()
      : [];
  }

  @Put('cancellation-policy/:tierKey')
  @RequirePermission('pricing.edit')
  updateCancellationTier(
    @CurrentUser() user: AuthUser,
    @Param('tierKey') tierKey: string,
    @Body() dto: UpdateCancellationPolicyTierDto,
  ) {
    return this.cancellationPolicyService?.updateTier(tierKey, dto, user.id);
  }

  @Post('cancellation-policy/simulate')
  @RequirePermission('pricing.view')
  simulateCancellation(@Body() dto: SimulateCancellationDto) {
    return this.cancellationPolicyService?.simulate(dto);
  }

  /** Own policy for one service, starting as a copy of the shared one. */
  @Post('cancellation-policy/services/:serviceType')
  @RequirePermission('pricing.edit')
  createOwnCancellationPolicy(
    @CurrentUser() user: AuthUser,
    @Param('serviceType') serviceType: string,
    @Req() req: { ip?: string },
  ) {
    this.assertOffered(serviceType);
    return this.cancellationPolicyService?.createOwnPolicy(
      serviceType,
      user.id,
      req.ip,
    );
  }

  @Delete('cancellation-policy/services/:serviceType')
  @RequirePermission('pricing.edit')
  removeOwnCancellationPolicy(
    @CurrentUser() user: AuthUser,
    @Param('serviceType') serviceType: string,
    @Req() req: { ip?: string },
  ) {
    this.assertOffered(serviceType);
    return this.cancellationPolicyService?.removeOwnPolicy(
      serviceType,
      user.id,
      req.ip,
    );
  }

  @Get('waiting-times')
  @RequirePermission('pricing.view')
  waitingTimes() {
    return this.waiting?.list() ?? [];
  }

  @Put('waiting-times/:serviceType')
  @RequirePermission('pricing.edit')
  saveWaitingTimes(
    @CurrentUser() user: AuthUser,
    @Param('serviceType') serviceType: string,
    @Body() dto: WaitingTimeDto,
    @Req() req: { ip?: string },
  ) {
    this.assertOffered(serviceType);
    return this.waiting?.save(user.id, serviceType, dto, req.ip);
  }

  @Get('driver-cancellations/report')
  @RequirePermission('drivers.view')
  driverCancellationsReport(
    @Query('windowDays') windowDays?: string,
    @Query('threshold') threshold?: string,
  ) {
    return this.driverCancellationService?.getRepeatOffendersReport({
      windowDays: windowDays ? parseInt(windowDays, 10) : undefined,
      threshold: threshold ? parseInt(threshold, 10) : undefined,
    });
  }

  @Get('driver-cancellations/records')
  @RequirePermission('drivers.view')
  driverCancellationRecords(
    @Query('driverId') driverId?: string,
    @Query('reasonCode') reasonCode?: string,
    @Query('isJustified') isJustified?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.driverCancellationService?.getCancellationRecords({
      driverId,
      reasonCode,
      isJustified:
        isJustified === 'true'
          ? true
          : isJustified === 'false'
            ? false
            : undefined,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Post('driver-cancellations/records/:id/override')
  @RequirePermission('drivers.suspend')
  overrideCancellationJustification(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: OverrideCancellationJustificationDto,
    @Req() req: { ip?: string },
  ) {
    return this.driverCancellationService?.overrideJustification(user.id, id, {
      ...dto,
      ip: req.ip,
    });
  }

  @Get('driver-cancellations/reasons')
  @RequirePermission('pricing.view')
  driverCancellationReasons() {
    return this.driverCancellationService?.getActiveReasons() ?? [];
  }

  @Put('driver-cancellations/reasons/:code')
  @RequirePermission('pricing.edit')
  updateDriverCancellationReason(
    @CurrentUser() user: AuthUser,
    @Param('code') code: string,
    @Body() dto: UpdateProviderReasonDto,
    @Req() req: { ip?: string },
  ) {
    return this.driverCancellationService?.updateReason(user.id, code, {
      ...dto,
      ip: req.ip,
    });
  }

  @Post('drivers/:driverId/warnings')
  @RequirePermission('drivers.suspend')
  issueDriverWarning(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Body() dto: IssueDriverWarningDto,
    @Req() req: { ip?: string },
  ) {
    return this.driverCancellationService?.issueWarning(user.id, driverId, {
      ...dto,
      ip: req.ip,
    });
  }

  @Post('drivers/:driverId/terminate')
  @RequirePermission('users.suspend')
  terminateDriver(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Body() dto: TerminateDriverDto,
    @Req() req: { ip?: string },
  ) {
    return this.driverCancellationService?.terminateDriver(user.id, driverId, {
      ...dto,
      ip: req.ip,
    });
  }

  @Patch('promos/:id')
  @RequirePermission('promos.edit')
  patchPromo(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: PatchPromoDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.patchPromo(user.id, id, dto, req.ip);
  }

  @Delete('promos/:id')
  @RequirePermission('promos.edit')
  deletePromo(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.deletePromo(user.id, id, req.ip);
  }

  @Get('cms/pages')
  @RequirePermission('cms.view')
  cmsPages(@Query('kind') kind?: string) {
    return this.ops.listCmsPages(kind);
  }

  @Get('catalog')
  @RequirePermission('catalog.view')
  catalog() {
    return this.ops.listCatalog();
  }

  @Put('catalog')
  @RequirePermission('catalog.edit')
  upsertCatalog(
    @CurrentUser() user: AuthUser,
    @Body() dto: Record<string, unknown>,
    @Req() req: { ip?: string },
  ) {
    const id = typeof dto.id === 'string' ? dto.id : undefined;
    return this.ops.upsertCatalog(user.id, id, dto as never, req.ip);
  }

  @Get('zones')
  @RequirePermission('drivers.view')
  zones() {
    return this.ops.listZones();
  }

  @Post('zones')
  @RequirePermission('kyc.edit')
  createZone(
    @CurrentUser() user: AuthUser,
    @Body() dto: AdminCreateZoneDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.createZone(user.id, dto, req.ip);
  }

  @Put('zones/:id')
  @RequirePermission('kyc.edit')
  updateZone(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateZoneDto,
    @Req() req: { ip?: string },
  ) {
    return this.ops.updateZone(user.id, id, dto, req.ip);
  }

  @Delete('zones/:id')
  @RequirePermission('kyc.edit')
  deleteZone(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: { ip?: string },
  ) {
    return this.ops.deleteZone(user.id, id, req.ip);
  }

  @Get('referrals')
  @RequirePermission('dashboard.view')
  referrals() {
    return this.ops.listReferrals();
  }

  @Get('growth')
  @RequirePermission('dashboard.view')
  growth() {
    return this.ops.growthStats();
  }

  @Get('chat/flagged')
  @RequirePermission('chat.view')
  flagged() {
    return this.ops.flaggedChat();
  }

  @Get('chat/threads')
  @RequirePermission('chat.view')
  chatThreads(@Query('flagged') flagged?: string) {
    return this.ops.listChatThreads({
      flaggedOnly: flagged === '1' || flagged === 'true',
    });
  }

  @Get('chat/threads/:rideId')
  @RequirePermission('chat.view')
  chatThread(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Query('refresh') refresh?: string,
  ) {
    // The open page reloads every few seconds; only opening it is audited.
    return this.ops.getChatThreadByRide(rideId, refresh ? undefined : user.id);
  }

  @Post('chat/threads/:rideId/messages')
  @RequirePermission('chat.reply')
  sendChatMessage(
    @CurrentUser() user: AuthUser,
    @Param('rideId') rideId: string,
    @Body() dto: { body: string },
  ) {
    return this.ops.sendChatMessage(user.id, rideId, dto.body);
  }

  @Get('risk/accounts')
  @RequirePermission('risk.view')
  risk() {
    return this.ops.riskAccounts();
  }

  @Get('watchlist')
  @RequirePermission('risk.view')
  watchlist() {
    return this.ops.listWatchlist();
  }

  @Post('watchlist/:userId')
  @RequirePermission('risk.act')
  watch(
    @CurrentUser() user: AuthUser,
    @Param('userId') userId: string,
    @Body() dto: { reason: string },
  ) {
    return this.ops.watchlist(user.id, userId, dto.reason);
  }

  @Delete('watchlist/:userId')
  @RequirePermission('risk.act')
  unwatch(@CurrentUser() user: AuthUser, @Param('userId') userId: string) {
    return this.ops.unwatch(user.id, userId);
  }

  @Get('cases')
  @RequirePermission('cases.view')
  cases(
    @CurrentUser() user: AuthUser,
    @Query('queue') queue?: string,
    @Query('type') type?: SupportCaseType,
  ) {
    return this.ops.listCases(user, { queue, type });
  }

  @Get('cases/assignees')
  @RequirePermission('cases.assign')
  caseAssignees() {
    return this.ops.listCaseAssignees();
  }

  @Get('cases/:id')
  @RequirePermission('cases.view')
  getCase(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ops.getCase(user, id);
  }

  @Post('cases')
  @RequirePermission('cases.manage')
  createCase(@CurrentUser() user: AuthUser, @Body() dto: CaseCreateDto) {
    return this.ops.createCase(user, {
      ...dto,
      type: dto.type as SupportCaseType | undefined,
    });
  }

  @Patch('cases/:id')
  @RequirePermission('cases.manage')
  updateCase(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body()
    dto: {
      status?: SupportCaseStatus;
      assigneeId?: string | null;
      note?: string;
    },
  ) {
    return this.ops.updateCase(user, id, dto);
  }

  @Get('notifications/templates')
  @RequirePermission('notifications.view')
  templates() {
    return this.ops.listTemplates();
  }

  @Put('notifications/templates')
  @RequirePermission('notifications.send')
  upsertTemplate(
    @Body()
    dto: {
      id?: string;
      key: string;
      channel: string;
      title: string;
      body: string;
      active?: boolean;
    },
  ) {
    return this.ops.upsertTemplate(dto);
  }

  @Get('notifications/deliveries')
  @RequirePermission('notifications.view')
  deliveries(@Query('channel') channel?: string) {
    return this.ops.listDeliveries(channel);
  }

  @Get('notifications/campaigns')
  @RequirePermission('notifications.view')
  campaigns() {
    return this.ops.listCampaigns();
  }

  @Get('notifications/estimate')
  @RequirePermission('notifications.send')
  estimate(
    @Query('segment') segment?: string,
    @Query('userId') userId?: string,
    @Query('city') city?: string,
  ) {
    return this.ops.estimateBroadcast({
      segment: segment || 'PASSENGERS',
      userId,
      city,
    });
  }

  @Get('announcements/active')
  @RequirePermission('notifications.view')
  announcements() {
    return this.ops.listActiveAnnouncements();
  }

  @Post('notifications/send')
  @RequirePermission('notifications.send')
  send(@CurrentUser() user: AuthUser, @Body() dto: BroadcastDto) {
    return this.ops.sendBroadcast(user.id, dto);
  }

  @Get('sessions')
  @RequirePermission('audit.view')
  sessions() {
    return this.ops.listSessions();
  }

  @Get('webhooks')
  @RequirePermission('settings.view')
  webhooks() {
    return this.ops.listWebhooks();
  }

  @Get('errors')
  @RequirePermission('settings.view')
  errors() {
    return this.ops.listErrors();
  }

  @Get('feature-flags')
  @RequirePermission('settings.view')
  flags() {
    return this.ops.listFlags();
  }

  @Patch('feature-flags/:key')
  @RequirePermission('settings.edit')
  setFlag(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Body() dto: { enabled: boolean },
  ) {
    return this.ops.setFlag(user.id, key, dto.enabled);
  }

  @Get('platform/health')
  @RequirePermission('settings.view')
  health() {
    return this.ops.platformHealth();
  }

  @Get('roles')
  @RequirePermission('roles.manage')
  roles() {
    return this.rbac.listRoles();
  }

  @Get('permissions')
  @RequirePermission('roles.manage')
  permissionCatalog() {
    return this.rbac.catalog();
  }

  @Put('roles/:id/permissions')
  @RequirePermission('roles.manage')
  setPerms(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: { permissions: string[] },
  ) {
    return this.rbac.setRolePermissions(user.id, id, dto.permissions ?? []);
  }

  @Get('reports/schema')
  @RequirePermission('reports.export')
  reportSchema() {
    return this.reports.schema();
  }

  @Get('reports/:kind/rows')
  @RequirePermission('reports.export')
  reportRows(@Param('kind') kind: string, @Query() query: ReportQuery) {
    return this.reports.page(kind, query);
  }

  @Get('reports/:kind')
  @RequirePermission('reports.export')
  async report(@Param('kind') kind: string, @Query() query: ReportQuery) {
    const csv = await this.reports.csv(kind, query);
    return new StreamableFile(Readable.from(csv, { objectMode: false }), {
      type: 'text/csv; charset=utf-8',
    });
  }
}
