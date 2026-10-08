import {
  Controller, Get, Post, Delete, Patch,
  Body, Param, UseGuards,
} from '@nestjs/common';
import { OrgContextGuard } from '../../common/guards/org-context.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentOrg, OrgContext } from '../../common/decorators/current-org.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ChatService } from './chat.service';
import { CreateSessionDto, SendMessageDto } from './dto/chat.dto';

@Controller('chat')
@UseGuards(OrgContextGuard, PermissionsGuard)
@RequirePermissions('playground:use')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Post('sessions')
  create(
    @Body() dto: CreateSessionDto,
    @CurrentOrg() org: OrgContext,
    @CurrentUser() me: { id: string },
  ) {
    return this.chat.createSession(org.organizationId, me.id, dto.modelId);
  }

  @Get('sessions')
  list(@CurrentOrg() org: OrgContext, @CurrentUser() me: { id: string }) {
    return this.chat.listSessions(org.organizationId, me.id);
  }

  @Get('sessions/:id/messages')
  messages(
    @Param('id') id: string,
    @CurrentOrg() org: OrgContext,
    @CurrentUser() me: { id: string },
  ) {
    return this.chat.listMessages(org.organizationId, me.id, id);
  }

  @Patch('sessions/:id')
  rename(
    @Param('id') id: string,
    @Body() body: { title: string },
    @CurrentOrg() org: OrgContext,
    @CurrentUser() me: { id: string },
  ) {
    return this.chat.renameSession(org.organizationId, me.id, id, body.title);
  }

  @Delete('sessions/:id')
  remove(
    @Param('id') id: string,
    @CurrentOrg() org: OrgContext,
    @CurrentUser() me: { id: string },
  ) {
    return this.chat.deleteSession(org.organizationId, me.id, id);
  }

  /** 发送消息：同步返回模型回复；失败时返回 502，会话内保留错误消息 */
  @Post('sessions/:id/messages')
  send(
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
    @CurrentOrg() org: OrgContext,
    @CurrentUser() me: { id: string },
  ) {
    return this.chat.sendMessage(org.organizationId, me.id, id, dto.content);
  }
}
