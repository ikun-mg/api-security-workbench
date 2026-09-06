import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NodeHeartbeatEntity } from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';

@Injectable()
export class NodeHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly startedAt = new Date();
  constructor(@InjectRepository(NodeHeartbeatEntity) private readonly nodes: Repository<NodeHeartbeatEntity>) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.write(), 5_000);
    this.timer.unref();
    void this.write();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  private async write(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const env = getEnvironment();
    try {
      await this.nodes.createQueryBuilder().insert().values({
        instanceId: env.instanceId, role: env.role, startedAt: this.startedAt, lastSeenAt: new Date(),
      }).orUpdate(['role', 'started_at', 'last_seen_at'], ['instance_id']).execute();
    } catch (error) {
      process.stderr.write(`${JSON.stringify({ level: 'error', event: 'node_heartbeat_failed', instance_id: env.instanceId, error: error instanceof Error ? error.name : 'unknown' })}\n`);
    } finally { this.busy = false; }
  }
}
