import { next, rewrite } from "@vercel/functions";

const BACKEND_UPSTREAM = "https://svl-kzxa.onrender.com";

export default function proxy(request: Request): Response {
  const url = new URL(request.url);
  const rawHost =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    url.hostname ||
    "";
  const host = rawHost.split(",")[0].trim().toLowerCase();

  if (url.pathname.startsWith("/api/")) {
    return rewrite(new URL(`${url.pathname}${url.search}`, BACKEND_UPSTREAM));
  }

  if (host.startsWith("adminsree.") || host.startsWith("admin.")) {
    if (url.pathname === "/" || url.pathname === "") {
      return rewrite(new URL("/admin.html", request.url));
    }
    if (url.pathname === "/admin") {
      return Response.redirect(new URL("/", request.url), 307);
    }
  }

  if (url.pathname === "/admin") {
    return rewrite(new URL("/admin.html", request.url));
  }

  return next();
}
