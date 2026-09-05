import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectEntity, ProjectTokenEntity } from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';
import { tokenDigest } from '../security/secrets.js';
import type { ProjectTokenContext } from './project-token.context.js';

@Injectable()
export class ProjectTokenAuthService {
  constructor(
    @InjectRepository(ProjectTokenEntity) private readonly tokens: Repository<ProjectTokenEntity>,
    @InjectRepository(ProjectEntity) private readonly projects: Repository<ProjectEntity>,
  ) {}

  async authenticate(token: string): Promise<ProjectTokenContext> {
    try {
      const entity = await this.tokens.findOneBy({
        tokenDigest: tokenDigest(token, getEnvironment().tokenPepper),
      });
      if (!entity || entity.status !== 'ACTIVE' || entity.revokedAt || entity.expiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException('Invalid project token');
      }
      const project = await this.projects.findOneBy({ id: entity.projectId, status: 'ACTIVE' });
      if (!project) throw new UnauthorizedException('Invalid project token');
      return { project, token: entity };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new HttpException(
        { statusCode: HttpStatus.SERVICE_UNAVAILABLE, code: 'AUTHORITY_UNAVAILABLE', message: 'Authoritative state is unavailable' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
