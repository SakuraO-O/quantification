import type {QueryTrace} from './performance.ts';
import { createClient } from "npm:@supabase/supabase-js@2.106.2";

function requiredEnv(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`missing_environment_variable:${name}`);
  return value;
}

function namedKey(jsonName: string, singleName: string, legacyName: string): string {
  const named = Deno.env.get(jsonName)?.trim();
  if (named) {
    const parsed = JSON.parse(named) as Record<string, string>;
    const key = parsed.default || Object.values(parsed)[0];
    if (key) return key;
  }
  const single = Deno.env.get(singleName)?.trim();
  if (single) return single;
  const legacy = Deno.env.get(legacyName)?.trim();
  if (legacy) return legacy;
  throw new Error(`missing_supabase_key:${jsonName}`);
}

export function supabaseClients(authHeader: string, trace?:QueryTrace, signal?:AbortSignal) {
  const url = requiredEnv("SUPABASE_URL");
  const publishableKey = namedKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY");
  const secretKey = namedKey("SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY");
  const scopedFetch=(input:RequestInfo|URL,init?:RequestInit)=>fetch(input,{...init,...(signal?{signal:init?.signal?AbortSignal.any([signal,init.signal]):signal}:{})});
  return {
    viewer: createClient(url, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: authHeader },...(trace?{fetch:(input:RequestInfo|URL,init?:RequestInit)=>trace.run('auth',()=>scopedFetch(input,init))}:{}) },
    }),
    admin: createClient(url, secretKey, {
      ...(trace?{global:{fetch:(input:RequestInfo|URL,init?:RequestInit)=>trace.run('db',()=>scopedFetch(input,init))}}:{}),
      auth: { autoRefreshToken: false, persistSession: false },
    }),
  };
}

export async function authorizedClients(authHeader: string, trace?:QueryTrace, signal?:AbortSignal) {
  const clients = supabaseClients(authHeader,trace,signal);
  try {
    const {data,error}=await clients.viewer.auth.getUser();
    if(error||!data.user){
      const status=Number(error?.status||0);
      const unavailable=!!error&&(status===429||status<400||status>=500);
      return {error:unavailable?'auth_unavailable' as const:'unauthorized' as const,status:unavailable?503:401,...clients};
    }
    return {user:data.user,...clients};
  }catch(_){return {error:'auth_unavailable' as const,status:503,...clients};}
}

export function canMaintainStockObservations(user: {app_metadata?: Record<string, unknown>}) {
  // Older accounts inherit the dashboard's authenticated maintenance access.
  // If permissions are explicitly assigned, honor the existing maintenance capability.
  const permissions = user.app_metadata?.permissions;
  return !Array.isArray(permissions) || permissions.includes("edit_configuration");
}

function normalizedOrigin(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

export function corsHeaders(request: Request) {
  const configured = Deno.env.get("DASHBOARD_ALLOWED_ORIGINS")
    || Deno.env.get("DASHBOARD_ALLOWED_ORIGIN")
    || "";
  const allowed = configured.split(",").map(normalizedOrigin).filter(Boolean);
  const requestOrigin = request.headers.get("Origin");
  const origin = requestOrigin ? normalizedOrigin(requestOrigin) : null;
  return {
    ...(origin && allowed.includes(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-region",
    "Access-Control-Expose-Headers": "Server-Timing, X-Request-ID, X-Query-Count",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}
