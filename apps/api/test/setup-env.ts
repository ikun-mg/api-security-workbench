process.env.NODE_ENV = 'test';
process.env.DATABASE_ENABLED = 'false';
process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters';
process.env.TOKEN_PEPPER = 'test-token-pepper-with-at-least-32-chars';
process.env.CREDENTIAL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.CORS_ORIGINS = 'http://localhost:5173';
