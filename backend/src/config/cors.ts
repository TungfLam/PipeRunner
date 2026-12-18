import type { CorsOptions } from "cors";
import { env } from "./env";

const configuredOrigins = env.FRONTEND_URL.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export function isAllowedCorsOrigin(origin?: string) {
  return !origin || configuredOrigins.includes(origin);
}

export const corsOptions: CorsOptions = {
  origin(origin, callback) {
    callback(isAllowedCorsOrigin(origin) ? null : new Error("Origin not allowed"), isAllowedCorsOrigin(origin));
  }
};
