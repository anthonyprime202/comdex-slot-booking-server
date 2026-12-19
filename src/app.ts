import { Elysia } from "elysia";
import { adminRoutes } from "./admin/routes";
import { db } from "./db/client";
import { productTable } from "./db/schema";
import { ApiError } from "./shared/api-error";
import {
  checkoutRoutes,
  businessRoutes,
  paymentRoutes,
  webhookRoutes,
  orderRoutes,
} from "./http/routes";
import { isAdminPath } from "./http/paths";
import { responseCorsHeaders, appendOriginVary } from './http/cors';

export const app = new Elysia({ prefix: "/api" })
  .onAfterHandle(({request,responseValue,set}) => {
    const cors = responseCorsHeaders(request);
    if (!cors) return;
    Object.assign(set.headers,cors);
    set.headers['Vary']=appendOriginVary(String(set.headers['Vary'] ?? ''));
    if (responseValue instanceof Response) {
      const headers=new Headers(responseValue.headers);
      for (const [name,value] of Object.entries(cors)) headers.set(name,value);
      headers.set('Vary',appendOriginVary(headers.get('Vary')));
      return new Response(responseValue.body,{status:responseValue.status,statusText:responseValue.statusText,headers});
    }

  })
  .onRequest(({ request, set }) => {
    if (isAdminPath(request)) return;
    if (request.headers.get("origin") === "http://localhost:5173") {
      set.headers["Access-Control-Allow-Origin"] = "http://localhost:5173";
      set.headers["Access-Control-Allow-Credentials"] = "true";
      set.headers["Access-Control-Expose-Headers"] = "Content-Disposition";
    }
    set.headers["Vary"] = "Origin";
    if (request.method === "OPTIONS") {
      set.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, OPTIONS";
      set.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Admin-CSRF";
      set.status = 204;
      return "";
    }
  })  .onError(({ error, code, set }) => {
    if (error instanceof ApiError) {
      set.status = error.status;

      return {
        code: error.code,
        message: error.message,
      };
    }

    if (code === "VALIDATION") {
      set.status = 422;

      return {
        code: "VALIDATION_ERROR",
        message: "Invalid request data.",
      };
    }

    if (code === "PARSE") {
      set.status = 400;

      return {
        code: "INVALID_BODY",
        message: "Unable to parse request body.",
      };
    }

    if (code === "NOT_FOUND") {
      set.status = 404;

      return {
        code: "NOT_FOUND",
        message: "Endpoint not found.",
      };
    }

    console.error(error);

    set.status = 500;

    return {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    };
  })
  .use(checkoutRoutes)
  .use(businessRoutes)
  .use(paymentRoutes)
  .use(webhookRoutes)
  .use(orderRoutes)
  .use(adminRoutes)
  .get("/products", () =>
    db
      .select({
        id: productTable.id,
        code: productTable.code,
        price: productTable.price,
        isActive: productTable.isActive,
      })
      .from(productTable),
  );
