import type { UserEntity, UserSessionEntity } from '../access/access.entities.js';

export interface AuthContext {
  user: UserEntity;
  session: UserSessionEntity;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}
