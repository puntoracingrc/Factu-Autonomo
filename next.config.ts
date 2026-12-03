import type { NextConfig } from "next";
import { buildSecurityResponseHeaders } from "./src/lib/security-response-headers";

const securityHeaders = buildSecurityResponseHeaders();
const isVercelBuild = process.env.VERCEL === "1";

const apiNoStoreHeaders = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "CDN-Cache-Control", value: "no-store" },
  { key: "Vercel-CDN-Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

const appNoIndexHeaders = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "CDN-Cache-Control", value: "no-store" },
  { key: "Vercel-CDN-Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

const appNoStoreHeaders = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "CDN-Cache-Control", value: "no-store" },
  { key: "Vercel-CDN-Cache-Control", value: "no-store" },
];

const appNoIndexRoutes = [
  "/tickets/:path*",
  "/rapido/:path*",
  "/catalogo/:path*",
  "/admin/:path*",
  "/auth/callback/:path*",
  "/avisos/:path*",
  "/clientes/:path*",
  "/configuracion/:path*",
  "/cuenta/:path*",
  "/drive/callback/:path*",
  "/facturas/:path*",
  "/gastos/:path*",
  "/google-auth/callback/:path*",
  "/importar/:path*",
  "/impuestos/:path*",
  "/presupuestos/:path*",
  "/productos/:path*",
  "/proveedores/:path*",
  "/recibos/:path*",
  "/rentabilidad-real/:path*",
];

const nextConfig: NextConfig = {
  async redirects() {
    return [{
      source: "/",
      has: [{ type: "host", value: "fast.facturacion-autonomos.app" }],
      destination: "/rapido/index.html",
      permanent: false,
    }];
  },
  async rewrites() {
    return [{ source: "/rapido", destination: "/rapido/index.html" }, { source: "/catalogo", destination: "/catalogo/index.html" }];
  },
  outputFileTracingIncludes: {
    "/api/verifactu/register": [
      "./test/fixtures/verifactu-official-artifacts/**/*",
    ],
  },
  eslint: {
    ignoreDuringBuilds: isVercelBuild,
  },
  typescript: {
    ignoreBuildErrors: isVercelBuild,
  },
  env: {
    NEXT_PUBLIC_CENTRAL_BUSINESS_QUOTE_CREATE_CANARY_ENABLED:
      process.env
        .NEXT_PUBLIC_CENTRAL_BUSINESS_QUOTE_CREATE_CANARY_ENABLED ?? "",
    NEXT_PUBLIC_CENTRAL_BUSINESS_QUOTE_CREATE_CANARY_USER_IDS:
      process.env.NEXT_PUBLIC_CENTRAL_BUSINESS_QUOTE_CREATE_CANARY_USER_IDS ??
      "",
    NEXT_PUBLIC_CENTRAL_BUSINESS_RECEIPT_CREATE_CANARY_ENABLED:
      process.env
        .NEXT_PUBLIC_CENTRAL_BUSINESS_RECEIPT_CREATE_CANARY_ENABLED ?? "",
    NEXT_PUBLIC_CENTRAL_BUSINESS_RECEIPT_CREATE_CANARY_USER_IDS:
      process.env.NEXT_PUBLIC_CENTRAL_BUSINESS_RECEIPT_CREATE_CANARY_USER_IDS ??
      "",
    NEXT_PUBLIC_VERCEL_ENV:
      process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.VERCEL_ENV ?? "",
    NEXT_PUBLIC_APP_BUILD_SHA:
      process.env.NEXT_PUBLIC_APP_BUILD_SHA ??
      process.env.VERCEL_GIT_COMMIT_SHA ??
      process.env.GITHUB_SHA ??
      "development",
  },
  ...(isVercelBuild
    ? {
        experimental: {
          webpackBuildWorker: true,
          webpackMemoryOptimizations: true,
        },
      }
    : {}),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/api/:path*",
        headers: apiNoStoreHeaders,
      },
      ...appNoIndexRoutes.map((source) => ({
        source,
        headers: appNoIndexHeaders,
      })),
      {
        source: "/consultor-fiscal/:path*",
        headers: appNoStoreHeaders,
      },
    ];
  },
  webpack: (config, { dev }) => {
    if (dev) {
      config.cache = false;
    }
    return config;
  },
};

export default nextConfig;
