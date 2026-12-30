import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageModule } from '../storage/storage.module';
import { WalletModule } from '../wallet/wallet.module';
import { MarketplaceModule } from '../marketplace/marketplace.module';
import { AdminOpsService } from './admin.service';
import { CaseActionsService } from './case-actions.service';
import { CaseActionsController } from './case-actions.controller';
import { AdminNoticesService } from './notices.service';
import { AdminNoticesController } from './notices.controller';
import { AdminRbacService } from './rbac.service';
import { ReportsService } from './reports.service';
import { AdminTeamController } from './team.controller';
import { AdminTeamService } from './team.service';
import { AdminOpsController } from './admin.controller';
import { AdminAnalyticsService } from './analytics.service';
import { AdminAnalyticsController } from './analytics.controller';
import { PlaceAnalyticsService } from './place-analytics.service';

@Module({
  imports: [
    AuthModule,
    ChatModule,
    NotificationsModule,
    StorageModule,
    WalletModule,
    MarketplaceModule,
  ],
  controllers: [
    ActivityController,
    CaseActionsController,
    AdminNoticesController,
    AdminTeamController,
    AdminOpsController,
    AdminAnalyticsController,
  ],
  providers: [
    ActivityService,
    CaseActionsService,
    AdminOpsService,
    AdminRbacService,
    AdminTeamService,
    AdminNoticesService,
    AdminAnalyticsService,
    PlaceAnalyticsService,
    ReportsService,
  ],
  exports: [AdminOpsService, AdminRbacService, AdminAnalyticsService],
})
export class AdminModule {}
