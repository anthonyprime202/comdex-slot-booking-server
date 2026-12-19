import { isAdminPath } from './paths';

export function responseCorsHeaders(request: Request) {
  const origin = request.headers.get('origin');
  const allowed = isAdminPath(request)
    ? (Bun.env.ADMIN_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean)
    : (Bun.env.PUBLIC_ALLOWED_ORIGINS ?? (Bun.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173')).split(',').map(value => value.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return undefined;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Expose-Headers': 'Content-Disposition',
  };
}

export function appendOriginVary(value: string | null) {
  const fields = (value ?? '').split(',').map(field => field.trim()).filter(Boolean);
  if (!fields.some(field => field.toLowerCase() === 'origin' || field === '*')) fields.push('Origin');
  return fields.join(', ');
}
