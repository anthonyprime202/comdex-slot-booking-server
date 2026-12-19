import { test, expect, spyOn } from "bun:test";
import { app } from "../src/app";
import { db } from "../src/db/client";

test('production public origins work independently on success, errors and preflight', async()=>{
  const keys=['NODE_ENV','PUBLIC_ALLOWED_ORIGINS','ADMIN_ALLOWED_ORIGINS','ADMIN_PASSWORD_HASH'] as const;
  const saved=keys.map(key=>Bun.env[key]);
  Bun.env.NODE_ENV='production';
  Bun.env.PUBLIC_ALLOWED_ORIGINS='https://shop.vercel.app, https://shop.example.com';
  delete Bun.env.ADMIN_ALLOWED_ORIGINS; delete Bun.env.ADMIN_PASSWORD_HASH;
  const select=spyOn(db,'select').mockImplementation((()=>({from:()=>Promise.resolve([])})) as any);
  const call=(path:string,origin:string,method='GET',body?:string)=>app.handle(new Request('http://localhost/api'+path,{method,headers:{origin,'content-type':'application/json'},body}));
  try {
    for(const origin of ['https://shop.vercel.app','https://shop.example.com']) {
      const success=await call('/products',origin);
      expect(success.status).toBe(200);
      expect(success.headers.get('access-control-allow-origin')).toBe(origin);
      const error=await call('/checkout/quote',origin,'POST','{}');
      expect(error.status).toBe(422);
      expect(error.headers.get('access-control-allow-origin')).toBe(origin);
      const preflight=await call('/checkout/order',origin,'OPTIONS');
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
      const admin=await call('/admin/products',origin);
      expect(admin.status).toBe(503);
      expect(admin.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await call('/products','https://shop.vercel.app.evil.example')).headers.get('access-control-allow-origin')).toBeNull();
    expect((await call('/products','http://localhost:5173')).headers.get('access-control-allow-origin')).toBeNull();
    delete Bun.env.PUBLIC_ALLOWED_ORIGINS;
    expect((await call('/products','https://shop.vercel.app')).headers.get('access-control-allow-origin')).toBeNull();
  } finally {
    select.mockRestore();
    keys.forEach((key,index)=>{if(saved[index]===undefined)delete Bun.env[key];else Bun.env[key]=saved[index];});
  }
});

test("assembled API isolates admin hooks and CORS without admin configuration", async () => {
  const names = ['ADMIN_PASSWORD_HASH', 'ADMIN_ALLOWED_ORIGINS', 'RAZORPAY_WEBHOOK_SECRET'] as const;
  const saved = names.map(name => Bun.env[name]);
  delete Bun.env.ADMIN_PASSWORD_HASH;
  delete Bun.env.ADMIN_ALLOWED_ORIGINS;
  Bun.env.RAZORPAY_WEBHOOK_SECRET = 'test-only';
  const chain: any = { then: (resolve: any) => Promise.resolve([]).then(resolve) };
  for (const method of ['from','where','limit']) chain[method] = () => chain;
  const select = spyOn(db, 'select').mockImplementation((() => chain) as any);
  const transaction = spyOn(db, 'transaction').mockResolvedValue(0 as any);
  const call = (path: string, method = 'GET', body?: string, origin = 'http://localhost:5173') => app.handle(new Request('http://localhost/api'+path, {
    method, headers: { origin, 'content-type': 'application/json', 'x-admin-csrf': '1' }, body,
  }));
  try {
    for (const path of ['/checkout/availability','/products','/business/lookup?gstin=22AAAAA0000A1ZC']) {
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      expect(response.headers.get('cache-control')).not.toBe('no-store');
    }
    for (const path of ['/checkout/quote','/payment/verify']) {
      const response = await call(path,'POST','{}');
      expect(response.status).toBe(422);
      expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      expect((await response.json()).code).toBe('VALIDATION_ERROR');
    }
    const webhook = await call('/webhooks/razorpay','POST','{}');
    expect(webhook.status).toBe(401);
    expect((await webhook.json()).code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(webhook.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect((await call('/checkout/availability','OPTIONS')).status).toBe(204);
    for (const path of ['/admin/session','/admin/dashboard','/admin/products']) {
      const response = await call(path);
      expect(response.status).toBe(503);
      expect((await response.json()).code).toBe('ADMIN_NOT_CONFIGURED');
    }
    expect((await call('/admin/login','POST','{"password":"test"}')).status).toBe(503);
    Bun.env.ADMIN_ALLOWED_ORIGINS = 'http://localhost:5173';
    const unavailable = await call('/admin/session');
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    Bun.env.ADMIN_PASSWORD_HASH = await Bun.password.hash('test-only');
    expect((await call('/admin/session')).status).toBe(401);
    const forbidden = await call('/admin/session','GET',undefined,'https://untrusted.example');
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get('access-control-allow-origin')).toBeNull();
    expect((await call('/admin/session','OPTIONS',undefined,'https://untrusted.example')).status).toBe(403);
    expect((await call('/admin/session','OPTIONS')).status).toBe(204);
  } finally {
    select.mockRestore(); transaction.mockRestore();
    names.forEach((name,index) => { if (saved[index] === undefined) delete Bun.env[name]; else Bun.env[name] = saved[index]; });
  }
});

test('authenticated product responses retain CORS headers', async () => {
  const saved = {hash:Bun.env.ADMIN_PASSWORD_HASH,origins:Bun.env.ADMIN_ALLOWED_ORIGINS};
  Bun.env.ADMIN_PASSWORD_HASH=await Bun.password.hash('test-only');
  Bun.env.ADMIN_ALLOWED_ORIGINS='http://localhost:5173';
  const chain:any={from:()=>chain,where:()=>Promise.resolve([{expiresAt:new Date(Date.now()+60000)}])};
  const select=spyOn(db,'select').mockImplementation((()=>chain) as any);
  const execute=spyOn(db,'execute').mockResolvedValue([{id:'test-product',code:'weekly_promo',price:500000}] as any);
  try {
    const {cookieName}=await import('../src/admin/auth');
    for(const useNetwork of [false,true]) {
      const server=useNetwork?Bun.serve({port:0,fetch:app.fetch}):undefined;
      try {
        const request=new Request(`${server?server.url:'http://localhost'}/api/admin/products`,{headers:{origin:'http://localhost:5173',cookie:`${cookieName()}=${'ab'.repeat(32)}`}});
        const response=server?await fetch(request):await app.handle(request);
        expect(response.status).toBe(200);
        expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
        expect(response.headers.get('access-control-allow-credentials')).toBe('true');
      } finally {server?.stop(true);}
    }
  } finally {
    select.mockRestore();execute.mockRestore();
    if(saved.hash===undefined) delete Bun.env.ADMIN_PASSWORD_HASH; else Bun.env.ADMIN_PASSWORD_HASH=saved.hash;
    if(saved.origins===undefined) delete Bun.env.ADMIN_ALLOWED_ORIGINS; else Bun.env.ADMIN_ALLOWED_ORIGINS=saved.origins;
  }
});
