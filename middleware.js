/*
 * Vercel Routing Middleware: runs before every request (pages, assets, /api).
 * Keeps Mini Muse private when APP_ACCESS_KEY is set — see server/api/access.js.
 * With no key set it lets everything through, so deploying this changes nothing
 * until you add the key in Vercel and redeploy.
 */
import { next } from "@vercel/functions/middleware";
import { gate } from "./server/api/access.js";

export default async function middleware(request) {
  const blocked = await gate(request, process.env.APP_ACCESS_KEY);
  return blocked || next();
}
