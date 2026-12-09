import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.use(helmet());

  const isProd = (process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const rawCorsOrigin = process.env.CORS_ORIGIN?.trim();
  if (isProd && (!rawCorsOrigin || rawCorsOrigin === '*')) {
    throw new Error(
      '[OP-01 Security] CORS_ORIGIN wajib ditetapkan secara eksplisit (bukan wildcard *) pada mode production',
    );
  }

  app.enableCors({
    origin: rawCorsOrigin ? rawCorsOrigin.split(',').map((o) => o.trim()) : '*',
    credentials: true,
  });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('ZKVote Backend API')
    .setDescription(
      'Blockchain-Based E-Voting with Zero-Knowledge Proof (Semaphore v4) Backend API',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'x-oracle-api-key', in: 'header' }, 'oracle-api-key')
    .addApiKey({ type: 'apiKey', name: 'x-admin-api-key', in: 'header' }, 'admin-api-key')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
  console.log(`ZKVote Backend running on http://localhost:${port}/api`);
}

bootstrap();

