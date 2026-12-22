import { next, rewrite } from "@vercel/functions";

const BACKEND_UPSTREAM = "https://svl-kzxa.onrender.com";

const GONE_WP_PREFIXES = [
  "/cart",
  "/checkout",
  "/my-account",
  "/comments/",
  "/feed",
  "/wp-admin",
  "/wp-content",
  "/wp-includes",
  "/wp-json",
  "/xmlrpc.php"
];

function isGoneWpPath(pathname) {
  const lower = pathname.toLowerCase();
  return GONE_WP_PREFIXES.some(
    (prefix) =>
      lower === prefix ||
      lower === `${prefix}/` ||
      lower.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
  );
}

export default async function proxy(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawHost =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    url.hostname ||
    "";
  const host = rawHost.split(",")[0].trim().toLowerCase();

  if (url.pathname === "/sitemap.xml" || url.pathname === "/image-sitemap.xml") {
    try {
      const upstreamPath =
        url.pathname === "/image-sitemap.xml" ? "/api/image-sitemap.xml" : "/api/sitemap.xml";
      const upstreamRes = await fetch(new URL(upstreamPath, BACKEND_UPSTREAM), {
        headers: { Accept: "application/xml" },
        signal: AbortSignal.timeout(5500)
      });
      if (upstreamRes.ok) {
        const xml = await upstreamRes.text();
        if (xml.includes("<urlset")) {
          return new Response(xml, {
            status: 200,
            headers: {
              "Content-Type": "application/xml; charset=utf-8",
              "Cache-Control": "public, max-age=0, s-maxage=30, must-revalidate",
              "X-Content-Type-Options": "nosniff"
            }
          });
        }
      }
    } catch {
      // Fall back cleanly to static build-time XML sitemap in dist/
    }
    return next();
  }

  if (url.pathname.startsWith("/images/")) {
    return rewrite(new URL(`${url.pathname}${url.search}`, BACKEND_UPSTREAM));
  }

  if (url.pathname.startsWith("/api/")) {
    return rewrite(new URL(`${url.pathname}${url.search}`, BACKEND_UPSTREAM));
  }

  if (isGoneWpPath(url.pathname)) {
    return new Response("410 Gone — Legacy page permanently removed.", {
      status: 410,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "public, max-age=3600"
      }
    });
  }

  if (host.startsWith("adminsree.") || host.startsWith("admin.")) {
    if (url.pathname === "/" || url.pathname === "") {
      return rewrite(new URL("/admin.html", request.url));
    }
    if (url.pathname === "/admin") {
      return Response.redirect(new URL("/", request.url), 307);
    }
  }

  if (url.pathname === "/") {
    if (url.searchParams.has("et_core_page_resource")) {
      return Response.redirect(new URL("/", url.origin), 301);
    }
    if (url.searchParams.has("s")) {
      const term = (url.searchParams.get("s") || "").trim();
      if (!term || term === "{search_term_string}") {
        return Response.redirect(new URL("/", url.origin), 301);
      }
      return Response.redirect(
        new URL(`/products-and-services?q=${encodeURIComponent(term)}`, url.origin),
        301
      );
    }
  }

  if (url.pathname === "/admin") {
    return rewrite(new URL("/admin.html", request.url));
  }

  return next();
}
