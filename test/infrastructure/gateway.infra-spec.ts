import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Controller, Post, Req, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  AppThrottlerGuard,
  configureApp,
} from '../../libs/common/src/index.js';

const run = promisify(execFile);
const docker = async (...args: string[]) =>
  (
    await run('docker', args, { encoding: 'utf8', timeout: 180_000 })
  ).stdout.trim();
@Controller('auth')
class ProbeController {
  @Post('login')
  login(@Req() request: Request) {
    return { ip: request.ip };
  }
}

it('real Nginx overwrites spoofed forwarding headers and preserves independent client buckets', async () => {
  const suffix = randomUUID().slice(0, 8);
  const network = `gateway-test-${suffix}`;
  const nginx = `gateway-nginx-${suffix}`;
  const client = `gateway-client-${suffix}`;
  const dir = await mkdtemp(join(tmpdir(), 'backend-gateway-test-'));
  let app: INestApplication | undefined;
  try {
    await docker('network', 'create', network);
    const module = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([{ name: 'default', limit: 5, ttl: 60_000 }]),
      ],
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();
    app = configureApp(module.createNestApplication(), {
      trustProxy: 'uniquelocal',
    });
    await app.listen(0, '0.0.0.0');
    const port = app.getHttpServer().address().port;
    const config = (await readFile(resolve('nginx/nginx.conf'), 'utf8'))
      .replaceAll('core:3001', `host.docker.internal:${port}`)
      .replaceAll('payments:3002', `host.docker.internal:${port}`)
      .replaceAll('notifications:3003', `host.docker.internal:${port}`);
    await writeFile(join(dir, 'nginx.conf'), config);
    await docker(
      'run',
      '-d',
      '--name',
      nginx,
      '--network',
      network,
      '--add-host',
      'host.docker.internal:host-gateway',
      '-v',
      `${dir}/nginx.conf:/etc/nginx/nginx.conf:ro`,
      'nginx:1.27-alpine',
    );
    const image = process.env.INFRA_NODE_IMAGE ?? 'node:24-alpine';
    await docker(
      'run',
      '-d',
      '--name',
      client,
      '--network',
      network,
      image,
      'sleep',
      '120',
    );
    const script =
      "const http=require('http');const out=[];let i=0;function next(){if(i===6){console.log(JSON.stringify(out));return;}http.request({host:process.argv[1],path:'/v1/auth/login',method:'POST',headers:{'X-Forwarded-For':'203.0.113.'+(++i)}},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{out.push({status:r.statusCode,body:b});next();});}).end();}next();";
    const first = JSON.parse(
      await docker('exec', client, 'node', '-e', script, nginx),
    );
    const statuses = first.map((row: { status: number }) => row.status);
    expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(statuses[5]).toBe(429);
    const ips = first
      .slice(0, 5)
      .map((row: { body: string }) => JSON.parse(row.body).ip);
    expect(new Set(ips).size).toBe(1);
    expect(ips[0]).not.toMatch(/^203\.0\.113\./);
    const direct = await fetch(`http://127.0.0.1:${port}/v1/auth/login`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '192.0.2.1' },
    });
    expect((await direct.json()).ip).not.toBe('192.0.2.1');
  } finally {
    await app?.close();
    for (const name of [client, nginx]) {
      try {
        await docker('rm', '-f', name);
      } catch {
        /* Partial setup. */
      }
    }
    try {
      await docker('network', 'rm', network);
    } catch {
      /* Partial setup. */
    }
    await rm(dir, { recursive: true, force: true });
  }
});
