import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { RedisIoAdapter } from './modules/realtime/redis-io.adapter';
import { StructuredLogger } from './common/services/structured-logger.service';

// BigInt（月度 Token 配额）默认无法 JSON.stringify，统一序列化为十进制字符串
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const isProd = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create(AppModule, {
    // 生产输出结构化 JSON 日志，便于 CloudWatch/ELK 解析；开发保留可读日志
    logger: isProd ? new StructuredLogger() : ['error', 'warn', 'log'],
  });

  const config = app.get(ConfigService);
  const port = config.get<number>('APP_PORT', 3001);

  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: config.get('WEB_URL', 'http://localhost:3000').split(','),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger
  const swaggerConfig = new DocumentBuilder()
    .setTitle('LLM Console API')
    .setDescription('大模型应用外围 Web 系统 - 身份/RBAC + API Key/模型目录/Playground/用量配额')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  app.setGlobalPrefix('api/v1');

  // WebSocket 走 Redis adapter，多节点部署时房间广播/presence 跨节点一致
  const redisAdapter = new RedisIoAdapter(app);
  try {
    await redisAdapter.connectToRedis(config.get<string>('REDIS_URL', 'redis://localhost:6379'));
    app.useWebSocketAdapter(redisAdapter);
  } catch (e) {
    Logger.warn(`Redis 不可用，WebSocket 降级为单机模式：${(e as Error).message}`, 'Bootstrap');
  }

  await app.listen(port);
  Logger.log(`LLM Console API running on http://localhost:${port}/api/v1`, 'Bootstrap');
  Logger.log(`Swagger docs at http://localhost:${port}/api/docs`, 'Bootstrap');
}
bootstrap();
