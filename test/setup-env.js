process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:5432/test";
process.env.LOG_LEVEL = "silent";
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 0).toString("base64");
