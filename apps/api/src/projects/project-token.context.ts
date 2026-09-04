import type { ProjectEntity, ProjectTokenEntity } from '../access/access.entities.js';

export interface ProjectTokenContext {
  project: ProjectEntity;
  token: ProjectTokenEntity;
}

declare module 'express-serve-static-core' {
  interface Request {
    projectAuth?: ProjectTokenContext;
  }
}
