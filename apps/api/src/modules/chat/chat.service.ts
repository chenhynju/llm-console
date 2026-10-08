import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
  BadGatewayException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

const UPSTREAM_TIMEOUT_MS = 60_000;
const HISTORY_LIMIT = 20;

interface PreparedTurn {
  session: { id: string; title: string };
  provider: { slug: string; baseUrl: string; envKey: string };
  model: {
    slug: string;
    maxOutputTokens: number;
    pricePerMTokIn: Prisma.Decimal | null;
    pricePerMTokOut: Prisma.Decimal | null;
  };
  history: Array<{ role: 'SYSTEM' | 'USER' | 'ASSISTANT'; content: string }>;
  isFirstTurn: boolean;
}

function startOfMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeEventsService,
  ) {}

  createSession(organizationId: string, userId: string, modelId: string) {
    return this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const model = await tx.aiModel.findFirst({
        where: { id: modelId, status: 'NORMAL', provider: { status: 'NORMAL' } },
      });
      if (!model) {
        throw new BadRequestException({ code: 'MODEL_NOT_FOUND', message: '模型不存在或已下线' });
      }
      const now = new Date();
      return tx.chatSession.create({
        data: {
          organizationId,
          userId,
          modelId,
          title: `新会话 ${now.getMonth() + 1}-${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        },
        include: { model: { include: { provider: true } } },
      });
    });
  }

  listSessions(organizationId: string, userId: string) {
    return this.prisma.withOrgUser(organizationId, userId, (tx) =>
      tx.chatSession.findMany({
        where: { organizationId, userId },
        orderBy: { lastMessageAt: 'desc' },
        take: 100,
        include: {
          model: { select: { slug: true, name: true, provider: { select: { slug: true, name: true } } } },
          _count: { select: { messages: true } },
        },
      }),
    );
  }

  async listMessages(organizationId: string, userId: string, sessionId: string) {
    return this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const session = await tx.chatSession.findFirst({
        where: { id: sessionId, organizationId, userId },
        select: { id: true },
      });
      if (!session) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: '会话不存在' });
      return tx.chatMessage.findMany({
        where: { sessionId },
        orderBy: { createdAt: 'asc' },
      });
    });
  }

  async deleteSession(organizationId: string, userId: string, sessionId: string) {
    return this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const deleted = await tx.chatSession.deleteMany({
        where: { id: sessionId, organizationId, userId },
      });
      if (deleted.count === 0) {
        throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: '会话不存在' });
      }
      return { ok: true };
    });
  }

  renameSession(organizationId: string, userId: string, sessionId: string, title: string) {
    return this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const existing = await tx.chatSession.findFirst({
        where: { id: sessionId, organizationId, userId },
      });
      if (!existing) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: '会话不存在' });
      return tx.chatSession.update({ where: { id: sessionId }, data: { title } });
    });
  }

  /**
   * 发送一条消息并同步取回模型回复（OpenAI Chat Completions 兼容协议）。
   * 阶段1（事务）：校验会话/配额 → 落用户消息；
   * 阶段2（事务外）：调用供应商，避免长事务；
   * 阶段3（事务）：落助手消息 + 用量流水，失败也留痕。
   */
  async sendMessage(
    organizationId: string,
    userId: string,
    sessionId: string,
    content: string,
  ) {
    const prepared = await this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const session = await tx.chatSession.findFirst({
        where: { id: sessionId, organizationId, userId },
        include: { model: { include: { provider: true } } },
      });
      if (!session) {
        throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: '会话不存在' });
      }
      if (session.model.status === 'DISABLED' || session.model.provider.status === 'DISABLED') {
        throw new BadRequestException({ code: 'MODEL_OFFLINE', message: '模型已下线，请新建会话选择其他模型' });
      }

      // 配额：自然月累计 input+output token
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { monthlyTokenQuota: true },
      });
      if (org && org.monthlyTokenQuota > 0n) {
        const agg = await tx.usageRecord.aggregate({
          where: { organizationId, success: true, createdAt: { gte: startOfMonth() } },
          _sum: { tokensIn: true, tokensOut: true },
        });
        const used = BigInt((agg._sum.tokensIn ?? 0) + (agg._sum.tokensOut ?? 0));
        if (used >= org.monthlyTokenQuota) {
          throw new HttpException(
            { code: 'QUOTA_EXCEEDED', message: '本月 Token 配额已用完，请联系管理员调整' },
            429,
          );
        }
      }

      const history = await tx.chatMessage.findMany({
        where: { sessionId, error: null },
        orderBy: { createdAt: 'asc' },
        take: HISTORY_LIMIT,
        select: { role: true, content: true },
      });

      await tx.chatMessage.create({ data: { sessionId, role: 'USER', content } });
      await tx.chatSession.update({
        where: { id: sessionId },
        data: {
          lastMessageAt: new Date(),
          // 首轮对话用提问内容做会话标题
          ...(history.length === 0 ? { title: content.slice(0, 24) } : {}),
        },
      });

      return {
        session: { id: session.id, title: session.title },
        provider: {
          slug: session.model.provider.slug,
          baseUrl: session.model.provider.baseUrl,
          envKey: session.model.provider.envKey,
        },
        model: {
          slug: session.model.slug,
          maxOutputTokens: session.model.maxOutputTokens,
          pricePerMTokIn: session.model.pricePerMTokIn,
          pricePerMTokOut: session.model.pricePerMTokOut,
        },
        history,
        isFirstTurn: history.length === 0,
      } satisfies PreparedTurn;
    });

    // -------- 阶段2：调用上游（不持有数据库事务） --------
    const startedAt = Date.now();
    let replyContent = '';
    let tokensIn = 0;
    let tokensOut = 0;
    let upstreamError: string | null = null;

    const apiKey = process.env[prepared.provider.envKey];
    if (!apiKey) {
      upstreamError = `服务端未配置供应商密钥 ${prepared.provider.envKey}`;
    } else {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
        const resp = await fetch(`${prepared.provider.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: prepared.model.slug,
            max_tokens: prepared.model.maxOutputTokens,
            messages: [
              ...prepared.history.map((m) => ({ role: m.role.toLowerCase(), content: m.content })),
              { role: 'user', content },
            ],
          }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);

        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw new Error(`上游返回 ${resp.status}：${text.slice(0, 300)}`);
        }
        const data = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        replyContent = data.choices?.[0]?.message?.content ?? '';
        tokensIn = data.usage?.prompt_tokens ?? 0;
        tokensOut = data.usage?.completion_tokens ?? 0;
        if (!replyContent) throw new Error('上游返回内容为空');
      } catch (e) {
        upstreamError = (e as Error).name === 'AbortError'
          ? '模型响应超时（60 秒）'
          : (e as Error).message;
        this.logger.warn(`LLM upstream ${prepared.provider.slug} failed: ${upstreamError}`);
      }
    }

    // -------- 阶段3：落助手消息与用量流水 --------
    const latencyMs = Date.now() - startedAt;
    const success = upstreamError === null;
    let cost: Prisma.Decimal | null = null;
    if (success) {
      const priceIn = prepared.model.pricePerMTokIn;
      const priceOut = prepared.model.pricePerMTokOut;
      if (priceIn || priceOut) {
        cost = new Prisma.Decimal(tokensIn)
          .mul(priceIn ?? 0)
          .add(new Prisma.Decimal(tokensOut).mul(priceOut ?? 0))
          .div(1_000_000);
      }
    }

    const assistantMessage = await this.prisma.withOrgUser(organizationId, userId, async (tx) => {
      const msg = await tx.chatMessage.create({
        data: {
          sessionId,
          role: 'ASSISTANT',
          content: replyContent || upstreamError || '调用失败',
          tokensIn: success ? tokensIn : null,
          tokensOut: success ? tokensOut : null,
          latencyMs,
          error: success ? null : upstreamError,
        },
      });
      await tx.usageRecord.create({
        data: {
          organizationId,
          userId,
          sessionId,
          providerSlug: prepared.provider.slug,
          modelSlug: prepared.model.slug,
          tokensIn: success ? tokensIn : 0,
          tokensOut: success ? tokensOut : 0,
          cost,
          success,
        },
      });
      return msg;
    });

    this.realtime.emitToUser(userId, 'ai:message:completed', {
      sessionId,
      messageId: assistantMessage.id,
      success,
    });

    if (!success) {
      throw new BadGatewayException({ code: 'AI_PROVIDER_ERROR', message: upstreamError });
    }
    return assistantMessage;
  }
}
