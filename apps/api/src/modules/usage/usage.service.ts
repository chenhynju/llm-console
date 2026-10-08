import { Injectable, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

function monthRange(month?: string): { start: Date; end: Date; label: string } {
  const now = new Date();
  let year = now.getFullYear();
  let mon = now.getMonth(); // 0-based
  if (month) {
    const m = /^(\d{4})-(\d{2})$/.exec(month);
    if (!m) throw new BadRequestException({ code: 'MONTH_INVALID', message: 'month 格式应为 YYYY-MM' });
    year = Number(m[1]);
    mon = Number(m[2]) - 1;
    if (mon < 0 || mon > 11) {
      throw new BadRequestException({ code: 'MONTH_INVALID', message: '月份不合法' });
    }
  }
  const start = new Date(year, mon, 1);
  const end = new Date(year, mon + 1, 1);
  const label = `${year}-${String(mon + 1).padStart(2, '0')}`;
  return { start, end, label };
}

@Injectable()
export class UsageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 月度用量汇总：配额、总 token/费用/调用数、按模型聚合、按天序列。
   * starter 规模下直接取当月流水在内存聚合；数据量大后应改为 SQL date_trunc 聚合。
   */
  async summary(organizationId: string, month?: string) {
    const { start, end, label } = monthRange(month);

    return this.prisma.withOrg(organizationId, async (tx) => {
      const [org, records] = await Promise.all([
        tx.organization.findUnique({
          where: { id: organizationId },
          select: { monthlyTokenQuota: true },
        }),
        tx.usageRecord.findMany({
          where: { organizationId, createdAt: { gte: start, lt: end } },
          select: {
            tokensIn: true,
            tokensOut: true,
            cost: true,
            success: true,
            modelSlug: true,
            createdAt: true,
          },
        }),
      ]);

      let tokensIn = 0;
      let tokensOut = 0;
      let cost = new Prisma.Decimal(0);
      let failed = 0;
      const byModel = new Map<string, { tokensIn: number; tokensOut: number; cost: Prisma.Decimal; calls: number }>();
      const byDay = new Map<string, number>();

      for (const r of records) {
        if (r.success) {
          tokensIn += r.tokensIn;
          tokensOut += r.tokensOut;
          if (r.cost) cost = cost.add(r.cost);
        } else {
          failed += 1;
        }

        const m = byModel.get(r.modelSlug) ?? { tokensIn: 0, tokensOut: 0, cost: new Prisma.Decimal(0), calls: 0 };
        m.calls += 1;
        if (r.success) {
          m.tokensIn += r.tokensIn;
          m.tokensOut += r.tokensOut;
          if (r.cost) m.cost = m.cost.add(r.cost);
        }
        byModel.set(r.modelSlug, m);

        const day = `${r.createdAt.getMonth() + 1}-${r.createdAt.getDate()}`;
        byDay.set(day, (byDay.get(day) ?? 0) + r.tokensIn + r.tokensOut);
      }

      return {
        month: label,
        quotaTokens: org?.monthlyTokenQuota?.toString() ?? '0',
        usedTokens: tokensIn + tokensOut,
        tokensIn,
        tokensOut,
        totalCost: cost.toNumber(),
        totalCalls: records.length,
        failedCalls: failed,
        byModel: [...byModel.entries()].map(([modelSlug, v]) => ({
          modelSlug,
          calls: v.calls,
          tokensIn: v.tokensIn,
          tokensOut: v.tokensOut,
          tokens: v.tokensIn + v.tokensOut,
          cost: v.cost.toNumber(),
        })),
        byDay: [...byDay.entries()].map(([day, tokens]) => ({ day, tokens })),
      };
    });
  }

  /** 用量流水分页（含调用人与模型） */
  records(
    organizationId: string,
    page: number,
    pageSize: number,
    modelSlug?: string,
  ) {
    const p = Math.max(1, page || 1);
    const ps = Math.min(100, Math.max(1, pageSize || 20));
    const where = {
      organizationId,
      ...(modelSlug ? { modelSlug } : {}),
    };

    return this.prisma.withOrg(organizationId, async (tx) => {
      const [total, items] = await Promise.all([
        tx.usageRecord.count({ where }),
        tx.usageRecord.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (p - 1) * ps,
          take: ps,
          include: { user: { select: { name: true, email: true } } },
        }),
      ]);
      return { total, page: p, pageSize: ps, items };
    });
  }
}
