/**
 * Tiny framework-free HTTP router with an Express-like handler API (req.params/query/body/headers,
 * res.status().json(), res.setHeader, res.send). Runs on Node and inside a Cloudflare Worker.
 */
export interface Request {
  method: string;
  path: string;
  headers: { authorization?: string };
  params: Record<string, string>;
  query: Record<string, string>;
  body: any;
}
export interface Response {
  status(code: number): Response;
  json(data: unknown): Response;
  send(text: string): Response;
  setHeader(name: string, value: string): Response;
}
export type NextFunction = () => void;
export type Handler = (req: any, res: Response, next: NextFunction) => unknown;

export interface RawRequest {
  method: string;
  url: string; // path + query, relative to the router mount point
  authorization?: string;
  bodyText?: string;
}
export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  handlers: Handler[];
}

export const MAX_BODY = 1024 * 1024;

export class Router {
  private routes: Route[] = [];

  private add(method: string, path: string, handlers: Handler[]) {
    const keys: string[] = [];
    const re = new RegExp('^' + path.replace(/\/:([A-Za-z_]+)/g, (_m, k: string) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
  }
  get(path: string, ...h: Handler[]) { this.add('GET', path, h); }
  post(path: string, ...h: Handler[]) { this.add('POST', path, h); }
  put(path: string, ...h: Handler[]) { this.add('PUT', path, h); }
  patch(path: string, ...h: Handler[]) { this.add('PATCH', path, h); }
  delete(path: string, ...h: Handler[]) { this.add('DELETE', path, h); }

  handle(raw: RawRequest): RawResponse {
    const out: RawResponse = { status: 200, headers: {}, body: '' };
    let done = false;
    const res: Response = {
      status(code) { out.status = code; return res; },
      setHeader(name, value) { out.headers[name] = value; return res; },
      json(data) {
        done = true;
        if (!out.headers['Content-Type']) out.headers['Content-Type'] = 'application/json; charset=utf-8';
        out.body = JSON.stringify(data);
        return res;
      },
      send(text) {
        done = true;
        if (!out.headers['Content-Type']) out.headers['Content-Type'] = 'text/plain; charset=utf-8';
        out.body = text;
        return res;
      },
    };
    const u = new URL(raw.url, 'http://x');
    const method = raw.method.toUpperCase();
    let pathMatched = false;
    for (const route of this.routes) {
      const m = route.re.exec(u.pathname);
      if (!m) continue;
      pathMatched = true;
      if (route.method !== method) continue;
      let body: any = {};
      if (raw.bodyText) {
        if (raw.bodyText.length > MAX_BODY) return { status: 413, headers: { 'Content-Type': 'application/json' }, body: '{"error":"Request too large"}' };
        try {
          body = JSON.parse(raw.bodyText);
        } catch {
          return { status: 400, headers: { 'Content-Type': 'application/json' }, body: '{"error":"Invalid JSON"}' };
        }
      }
      const params: Record<string, string> = {};
      route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      const req: Request = { method, path: u.pathname, headers: { authorization: raw.authorization }, params, query: Object.fromEntries(u.searchParams), body };
      try {
        let i = 0;
        const next = () => {
          const h = route.handlers[i++];
          if (h) h(req, res, next);
        };
        next();
      } catch (e) {
        console.error('[api] error', e);
        return { status: 500, headers: { 'Content-Type': 'application/json' }, body: '{"error":"Internal server error"}' };
      }
      if (!done) return { status: 500, headers: { 'Content-Type': 'application/json' }, body: '{"error":"No response"}' };
      return out;
    }
    return { status: pathMatched ? 405 : 404, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: pathMatched ? 'Method not allowed' : 'Not found' }) };
  }
}
