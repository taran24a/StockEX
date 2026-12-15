import pino from "pino";
import type { DestinationStream } from "pino";

export const sensitiveLogRedactions = [
  "req.headers.authorization",
  "headers.authorization",
  "headers.Authorization",
  "authorization",
  "Authorization",
  "password",
  "*.password",
  "password_hash",
  "*.password_hash",
  "token",
  "*.token",
  "access_token",
  "*.access_token",
  "refresh_token",
  "*.refresh_token",
  "GROWW_ACCESS_TOKEN",
  "*.GROWW_ACCESS_TOKEN"
] as const;

export function createLogger(destination?: DestinationStream) {
  const options = {
    level: process.env.LOG_LEVEL ?? "info",
    redact: [...sensitiveLogRedactions]
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}

// SYLLABUS: logging
export const logger = createLogger();
