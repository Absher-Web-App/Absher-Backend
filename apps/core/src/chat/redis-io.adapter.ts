import { type INestApplication, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import type { ParsedRedisConfig } from '@absher/common';

export interface RedisIoAdapterOptions {
  redis: ParsedRedisConfig;
  corsOrigins: string[];
}

export class RedisIoAdapter extends IoAdapter {
  private readonly redisLogger = new Logger(RedisIoAdapter.name);
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;

  constructor(
    app: INestApplication,
    private readonly options: RedisIoAdapterOptions,
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    const { redis } = this.options;
    const baseOptions = {
      host: redis.host,
      port: redis.port,
      username: redis.username,
      password: redis.password,
      db: redis.db,
      ...(redis.tls ? { tls: redis.tls } : {}),
    };

    this.pubClient = new Redis(baseOptions);
    this.subClient = this.pubClient.duplicate();

    this.pubClient.on('error', (err) => {
      this.redisLogger.warn(`Socket.IO Redis pubClient error: ${err.message}`);
    });
    this.subClient.on('error', (err) => {
      this.redisLogger.warn(`Socket.IO Redis subClient error: ${err.message}`);
    });

    await Promise.all([
      this.waitReady(this.pubClient),
      this.waitReady(this.subClient),
    ]);

    this.adapterConstructor = createAdapter(this.pubClient, this.subClient);
  }

  override createIOServer(
    port: number | undefined,
    options?: ServerOptions,
  ): Server {
    const serverOptions = {
      ...options,
      cors: {
        origin: this.options.corsOrigins.length
          ? this.options.corsOrigins
          : ['http://localhost:5173', 'http://localhost:3000'],
        credentials: true,
      },
    } as ServerOptions;

    const server = super.createIOServer(port, serverOptions);

    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }

    return server;
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    await this.closeRedisClients();
  }

  async closeRedisClients(): Promise<void> {
    await Promise.all([
      this.closeRedisClient(this.subClient),
      this.closeRedisClient(this.pubClient),
    ]);
    this.subClient = null;
    this.pubClient = null;
    this.adapterConstructor = null;
  }

  private waitReady(client: Redis): Promise<void> {
    if (client.status === 'ready') {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        client.off('ready', onReady);
        client.off('error', onError);
      };
      client.once('ready', onReady);
      client.once('error', onError);
    });
  }

  private async closeRedisClient(client: Redis | null): Promise<void> {
    if (!client) return;
    if (client.status === 'ready') {
      try {
        await client.quit();
        return;
      } catch {
        // Fall through to disconnect if connection dropped mid-quit.
      }
    }
    if (client.status !== 'end') {
      client.disconnect();
    }
  }
}

export async function attachRedisIoAdapter(
  app: INestApplication,
  options: RedisIoAdapterOptions,
): Promise<RedisIoAdapter> {
  const adapter = new RedisIoAdapter(app, options);
  await adapter.connectToRedis();
  app.useWebSocketAdapter(adapter);
  return adapter;
}
