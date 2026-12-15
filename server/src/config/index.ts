import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// SYLLABUS: fs/path and process/globals
const repositoryEnvironmentFile = fileURLToPath(new URL("../../../.env", import.meta.url));
dotenv.config({ path: process.env.DOTENV_CONFIG_PATH ?? repositoryEnvironmentFile });

export const EnvironmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().url().default("postgres://tradewise:tradewise@localhost:5432/tradewise"),
  MARKET_DATA_PROVIDER: z.enum(["synthetic", "groww"]).default("synthetic"),
  GROWW_ACCESS_TOKEN: z.string().trim().default(""),
  JWT_SECRET: z.string().min(32).default("local-development-secret-change-before-deployment"),
  MOCK_FEED_URL: z.string().url().default("http://localhost:4000"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().trim().min(1).max(128).default("llama3.2:3b"),
  CLIENT_ORIGIN: z.string().url().default("http://localhost:5173"),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  GOOGLE_CLIENT_ID: z.string().trim().default(""),
  GOOGLE_CLIENT_SECRET: z.string().trim().default(""),
  GOOGLE_REDIRECT_URI: z.string().url().default("http://localhost:3000/api/auth/google/callback"),
  MINIO_ENDPOINT: z.string().default("localhost"),
  MINIO_PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  MINIO_USE_SSL: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  MINIO_ACCESS_KEY: z.string().default("tradewise"),
  MINIO_SECRET_KEY: z.string().min(8).default("tradewise-local"),
  MINIO_BUCKET: z.string().default("tradewise-uploads"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info")
});

export type Environment = z.infer<typeof EnvironmentSchema>;

export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const parsed = EnvironmentSchema.safeParse(source);
  if (!parsed.success) {
    const invalidKeys = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "environment"))];
    throw new Error(`Invalid environment configuration for: ${invalidKeys.join(", ")}`);
  }
  if ((parsed.data.GOOGLE_CLIENT_ID.length > 0) !== (parsed.data.GOOGLE_CLIENT_SECRET.length > 0)) {
    throw new Error("Google OAuth configuration must set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET");
  }
  if (parsed.data.NODE_ENV === "production") {
    const requiredKeys = ["DATABASE_URL", "JWT_SECRET", "MINIO_ACCESS_KEY", "MINIO_SECRET_KEY", "CLIENT_ORIGIN"] as const;
    const missingKeys = requiredKeys.filter((key) => typeof source[key] !== "string" || source[key]!.trim() === "");
    if (missingKeys.length > 0) {
      throw new Error(`Production configuration must explicitly set: ${missingKeys.join(", ")}`);
    }
    const database = new URL(parsed.data.DATABASE_URL);
    const insecureKeys = [
      ...(parsed.data.GOOGLE_CLIENT_ID.length > 0 && new URL(parsed.data.GOOGLE_REDIRECT_URI).protocol !== "https:"
        ? ["GOOGLE_REDIRECT_URI"]
        : []),
      ...(parsed.data.JWT_SECRET === "local-development-secret-change-before-deployment" ||
          parsed.data.JWT_SECRET.length < 43 || parsed.data.JWT_SECRET.trim() !== parsed.data.JWT_SECRET
        ? ["JWT_SECRET"]
        : []),
      ...(database.username === "tradewise" && database.password === "tradewise" ? ["DATABASE_URL"] : []),
      ...(parsed.data.MINIO_ACCESS_KEY === "tradewise" ? ["MINIO_ACCESS_KEY"] : []),
      ...(parsed.data.MINIO_SECRET_KEY === "tradewise-local" || parsed.data.MINIO_SECRET_KEY.length < 32
        ? ["MINIO_SECRET_KEY"]
        : []),
      ...(new URL(parsed.data.CLIENT_ORIGIN).protocol !== "https:" ||
          new URL(parsed.data.CLIENT_ORIGIN).origin !== parsed.data.CLIENT_ORIGIN
        ? ["CLIENT_ORIGIN"]
        : [])
    ];
    if (insecureKeys.length > 0) {
      throw new Error(`Production configuration contains development values or insecure origins: ${[...new Set(insecureKeys)].join(", ")}`);
    }
  }
  return parsed.data;
}
