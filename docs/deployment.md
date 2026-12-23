# Render backend and Vercel frontend

Set these environment variables on Render using the exact deployed frontend origin, without a trailing slash.

```dotenv
NODE_ENV=production
PUBLIC_ALLOWED_ORIGINS=https://YOUR-FRONTEND.vercel.app
ADMIN_ALLOWED_ORIGINS=https://YOUR-FRONTEND.vercel.app
```

Both origin lists accept comma-separated exact origins. They are independent. Public CORS configuration never grants admin access. Public development CORS defaults to http://localhost:5173 when PUBLIC_ALLOWED_ORIGINS is absent. Production has no default public origin. Unlisted origins receive no CORS permission. Admin requests also undergo strict origin validation. Requests without Origin, such as Razorpay webhooks, continue to work without public CORS configuration.

Also configure DATABASE_URI, ADMIN_PASSWORD_HASH and the Razorpay credentials described in admin-api.md. Use the generated base64url password hash directly. Run the reviewed database migrations before enabling new API features. Start the service with `bun src/index.ts` with Bun installed. The server listens on 0.0.0.0 and Render's PORT, defaulting to 3000 locally.

Set `GSTIN_API_KEY` on the backend for `POST /api/business/verify`. Use the sandbox key in development or staging and a live key for real GST records. Keep the key out of frontend environment variables. A complete live lookup can cost 31 credits. The app limits new lookups per server process, and the provider limits requests across the account. Set a shared ingress limit for this public route if deploying multiple instances or running other clients on the same provider account. See [GSTIN verification](public-api.md#gstin-verification).

## Browser cookies

Public browser API calls can now go directly to Render when their origin is in PUBLIC_ALLOWED_ORIGINS. Admin sessions use HttpOnly, Secure production cookies with SameSite=Strict. CORS permission alone does not allow these cookies between unrelated vercel.app and onrender.com sites.

For admin access on these default domains, add this rewrite to the frontend project's vercel.json, preserving existing configuration.

```json
{
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://YOUR-BACKEND.onrender.com/api/:path*"
    }
  ]
}
```

Use relative `/api/...` frontend URLs and `credentials: 'include'` for login and all authenticated calls. Send JSON and `X-Admin-CSRF: 1` for admin mutations. Preserve Origin, Cookie, Set-Cookie and the CSRF header through the proxy. Do not cache authenticated responses. This setup also supports proxying public calls.

Alternatively, HTTPS custom domains such as app.example.com and api.example.com share a site and support the current cookie policy. Their origins still differ, so configure both backend allowlists with the frontend origin and include credentials in browser requests.

Keep secrets on Render. Configure Razorpay webhooks directly against `https://YOUR-BACKEND.onrender.com/api/webhooks/razorpay`. No frontend deployment or Render settings are changed by these source changes.
