import { CanActivate, ExecutionContext, Injectable, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { safeEqual } from '../common/crypto';
import { ApiError } from '../errors/api-error';
import { AuthContext, RequestMeta } from './auth-context';
import { COOKIE } from './cookies';
import { SessionService } from './session.service';

const PERMISSIONS_KEY = 'sgk:permissions';
const ACTOR_KEY = 'sgk:actor';
const ALLOW_DEMO_KEY = 'sgk:allow-demo';
const ALLOW_INVESTOR_KEY = 'sgk:allow-investor';

/** Route needs these staff permissions (Schema V1.2 §14.2). */
export const RequirePermissions = (...perms: string[]) => SetMetadata(PERMISSIONS_KEY, perms);
/** Route is only for this kind of user. */
export const RequireActor = (actor: 'STAFF' | 'GROWTH_PARTNER' | 'INVESTOR') => SetMetadata(ACTOR_KEY, actor);
/** A shared route an investor may also use (who-am-I). Every other route refuses an investor session (IRM: deny by default). */
/** A change the look-only demo account may make (0074). Every other change is refused. */
export const AllowDemo = () => SetMetadata(ALLOW_DEMO_KEY, true);
export const AllowInvestor = () => SetMetadata(ALLOW_INVESTOR_KEY, true);

type AuthedRequest = Request & { auth?: AuthContext };

/**
 * Every protected route: valid session (checked against the database on every call),
 * CSRF double-submit check on state-changing calls, then actor and permission checks.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly sessions: SessionService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const auth = await this.sessions.authenticate(req.cookies?.[COOKIE.access]);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) assertCsrf(req);
    const actor = this.reflector.getAllAndOverride<string | undefined>(ACTOR_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (actor && auth.actorType !== actor) throw new ApiError('FORBIDDEN');
    // An investor reaches only investor routes, even where a route has no actor mark (IRM Architecture v1.1 §6).
    if (auth.actorType === 'INVESTOR' && actor !== 'INVESTOR' && !this.reflector.getAllAndOverride<boolean>(ALLOW_INVESTOR_KEY, [ctx.getHandler(), ctx.getClass()])) {
      throw new ApiError('FORBIDDEN', { reason: 'WRONG_PANEL' });
    }
    if (auth.actorType === 'GROWTH_PARTNER' && auth.demo && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
      && !this.reflector.getAllAndOverride<boolean>(ALLOW_DEMO_KEY, [ctx.getHandler(), ctx.getClass()])) {
      throw new ApiError('DEMO_ACCOUNT');
    }
    const perms = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS_KEY, [ctx.getHandler(), ctx.getClass()]) ?? [];
    if (perms.length > 0) {
      if (auth.actorType !== 'STAFF' || !perms.every((p) => auth.permissions.includes(p))) throw new ApiError('FORBIDDEN');
    }
    req.auth = auth;
    return true;
  }
}

export function assertCsrf(req: Request): void {
  const cookie = req.cookies?.[COOKIE.csrf];
  const header = req.header('x-csrf-token');
  if (!cookie || !header || !safeEqual(String(cookie), String(header))) throw new ApiError('FORBIDDEN', { reason: 'CSRF' });
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().auth);

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const req = ctx.switchToHttp().getRequest<Request>();
  const res = ctx.switchToHttp().getResponse();
  return { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null, requestId: String(res.getHeader('X-Request-Id') ?? '') || null };
});
