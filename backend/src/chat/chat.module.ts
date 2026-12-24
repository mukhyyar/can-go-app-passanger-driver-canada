import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatController } from './chat.controller';
import { RideContactController } from './ride-contact.controller';
import { ChatService } from './chat.service';
import { SupportChatController } from './support-chat.controller';
import { SupportChatService } from './support-chat.service';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [ChatController, RideContactController, SupportChatController],
  providers: [ChatService, SupportChatService],
  exports: [ChatService, SupportChatService],
})
export class ChatModule {}
