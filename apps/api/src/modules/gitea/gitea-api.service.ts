import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { RedisService } from '../../common/services/redis.service';
import {
  decryptSettingSecretPayload,
  encryptSettingSecretPayload,
} from '../../common';
import { PrismaService } from '../../prisma';

export interface GiteaHealthStatus {
  readonly healthy: boolean;
  readonly internalUrl: string;
  readonly version?: string;
  readonly adminUsername?: string;
  readonly error?: string;
}

export interface GiteaOrganizationSummary {
  readonly id: number;
  readonly name: string;
  readonly fullName: string;
  readonly visibility: string;
}

export interface GiteaTemplateRepoMetadata {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly isTemplate: boolean;
  readonly defaultBranch: string;
  readonly cloneUrl: string;
}

export interface ExpectedGiteaCollaboratorIdentity {
  readonly userId?: string;
  readonly giteaUserId: number;
  readonly email: string;
}

export interface ProvisionStudentRepoInput {
  readonly templateOwner: string;
  readonly templateRepo: string;
  readonly targetOrg: string;
  readonly targetRepoName: string;
  readonly studentGiteaUsername?: string | null;
  readonly studentGiteaIdentity?: ExpectedGiteaCollaboratorIdentity | null;
  readonly webhookUrl: string;
  readonly webhookSecret: string;
}

export interface ProvisionedStudentRepoResult {
  readonly repoOwner: string;
  readonly repoName: string;
  readonly cloneUrl: string;
  readonly sshUrl: string;
  readonly branch: string;
}

interface GiteaOrgApiResponse {
  readonly id: number;
  readonly name?: string;
  readonly username?: string;
  readonly full_name?: string;
  readonly visibility?: string;
}

interface GiteaRepoApiResponse {
  readonly id: number;
  readonly name: string;
  readonly template?: boolean;
  readonly default_branch?: string;
  readonly clone_url?: string;
  readonly ssh_url?: string;
  readonly owner?: {
    readonly login?: string;
    readonly username?: string;
  };
}

interface GiteaHookApiResponse {
  readonly id: number;
  readonly config?: {
    readonly url?: string;
  };
}

interface GiteaVersionApiResponse {
  readonly version?: string;
}

interface GiteaUserApiResponse {
  readonly id?: number;
  readonly login?: string;
  readonly username?: string;
  readonly email?: string;
  readonly is_admin?: boolean;
}

interface GiteaAccessTokenApiResponse {
  readonly id?: number;
  readonly name?: string;
  readonly sha1?: string;
}

export interface GiteaSshUrlConfig {
  readonly sshBaseUrl?: string | null;
  readonly sshDomain?: string | null;
  readonly publicUrl?: string | null;
  readonly sshPort?: string | number | null;
}

export interface ResolvedLmsGiteaAccount {
  readonly userId: string;
  readonly email: string;
  readonly giteaUsername: string;
  readonly giteaUserId: number;
  readonly wasNewlyCreated?: boolean;
}

const DEFAULT_GITEA_ADMIN_USERNAME = 'lms-gitea-admin';
const DEFAULT_GITEA_ADMIN_PASSWORD = 'SmartLmsGiteaAdmin2026!';

export const GITEA_RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'root',
  'git',
  'gitea',
  'api',
  'org',
  'orgs',
  'user',
  'users',
  'repo',
  'repos',
  'login',
  'logout',
  'explore',
  'raw',
  'metrics',
  'healthz',
  'swagger',
  'oauth2',
  'webhooks',
  'settings',
  'notifications',
  'issues',
  'pulls',
  'stars',
  'releases',
  'assets',
  'public',
  'debug',
  'ghost',
  'status',
  'v2',
]);

export function sanitizeGiteaUsernameSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function deriveBaseGiteaUsername(input: {
  readonly institutionalCode?: string | null;
  readonly email: string;
}): string {
  const fromCode = input.institutionalCode
    ? sanitizeGiteaUsernameSlug(input.institutionalCode)
    : '';
  const emailLocalPart = input.email.split('@')[0] ?? '';
  const fromEmail = sanitizeGiteaUsernameSlug(emailLocalPart);

  let slug = (fromCode.length > 0 ? fromCode : fromEmail) || 'lms-user';
  slug = slug.slice(0, 26).replace(/^-+|-+$/g, '') || 'lms-user';

  if (GITEA_RESERVED_USERNAMES.has(slug)) {
    slug = `lms-${slug}`.slice(0, 26).replace(/^-+|-+$/g, '');
  }

  return slug;
}

function appendGiteaUsernameSuffix(baseSlug: string, suffix: string): string {
  const cleanSuffix = sanitizeGiteaUsernameSlug(suffix) || '000000';
  const maxTotalLength = 39;
  const maxBaseLength = Math.max(3, maxTotalLength - 1 - cleanSuffix.length);
  const trimmedBase =
    baseSlug.slice(0, maxBaseLength).replace(/^-+|-+$/g, '') || 'lms';
  return `${trimmedBase}-${cleanSuffix}`;
}

export function buildGiteaUsernameCandidates(
  baseSlug: string,
  userId: string,
): string[] {
  const compactId =
    userId.toLowerCase().replace(/-/g, '').replace(/[^a-z0-9]/g, '') ||
    '0000000000';
  const suffix6 = compactId.slice(0, 6) || '000000';
  const suffix10 = compactId.slice(0, 10) || suffix6;

  const ordered: string[] = [
    baseSlug,
    appendGiteaUsernameSuffix(baseSlug, suffix6),
    appendGiteaUsernameSuffix(baseSlug, suffix10),
  ];

  for (let counter = 1; counter <= 20; counter += 1) {
    ordered.push(appendGiteaUsernameSuffix(baseSlug, `${suffix10}-${counter}`));
  }

  return Array.from(new Set(ordered));
}

export function formatGiteaPublicSshUrl(
  repoOwner: string,
  repoName: string,
  config: GiteaSshUrlConfig = {},
): string {
  const cleanOwner = repoOwner.trim().replace(/^\/+|\/+$/g, '');
  const cleanRepo = repoName
    .trim()
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const resolvedPort = String(config.sshPort ?? '').trim() || '2222';

  const rawSshBase = config.sshBaseUrl?.trim() ?? '';
  if (rawSshBase.length > 0) {
    if (/^ssh:\/\//i.test(rawSshBase)) {
      return `${rawSshBase.replace(/\/+$/, '')}/${cleanOwner}/${cleanRepo}.git`;
    }
    const stripped = rawSshBase.replace(/\/+$/, '').replace(/:+$/, '');
    const withUser = stripped.includes('@') ? stripped : `git@${stripped}`;
    return `${withUser}:${cleanOwner}/${cleanRepo}.git`;
  }

  const rawSshDomain = config.sshDomain?.trim() ?? '';
  if (rawSshDomain.length > 0) {
    const withoutProto = rawSshDomain
      .replace(/^(ssh|https?):\/\//i, '')
      .replace(/^git@/i, '')
      .replace(/\/+.*$/, '');
    const [hostPartRaw, explicitPort] = withoutProto.split(':');
    const domainHost = (hostPartRaw ?? '').trim().toLowerCase();
    const isLocalOrInternal =
      domainHost === 'localhost' ||
      domainHost === '127.0.0.1' ||
      domainHost === 'gitea' ||
      domainHost === 'host.docker.internal';

    if (isLocalOrInternal) {
      const outHost = domainHost === '127.0.0.1' ? '127.0.0.1' : 'localhost';
      const port = explicitPort?.trim() || resolvedPort;
      return `ssh://git@${outHost}:${port}/${cleanOwner}/${cleanRepo}.git`;
    }
    if (explicitPort && explicitPort.trim().length > 0 && explicitPort.trim() !== '22') {
      return `ssh://git@${domainHost}:${explicitPort.trim()}/${cleanOwner}/${cleanRepo}.git`;
    }
    return `git@${domainHost}:${cleanOwner}/${cleanRepo}.git`;
  }

  const rawPublicUrl = config.publicUrl?.trim() || 'http://localhost:3002';
  let hostname = 'localhost';
  try {
    const parsed = new URL(
      /^[a-z]+:\/\//i.test(rawPublicUrl) ? rawPublicUrl : `https://${rawPublicUrl}`,
    );
    hostname = parsed.hostname.toLowerCase();
  } catch {
    hostname = 'localhost';
  }

  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === 'gitea' ||
    hostname === 'host.docker.internal'
  ) {
    const outHost = hostname === '127.0.0.1' ? '127.0.0.1' : 'localhost';
    return `ssh://git@${outHost}:${resolvedPort}/${cleanOwner}/${cleanRepo}.git`;
  }

  return `git@${hostname}:${cleanOwner}/${cleanRepo}.git`;
}

function isPrismaUniqueConstraintViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as { readonly code?: unknown }).code;
  return code === 'P2002';
}

function extractPositiveIntId(rawId: unknown): number | null {
  return typeof rawId === 'number' && Number.isInteger(rawId) && rawId > 0
    ? rawId
    : null;
}

export function isPlaceholderGiteaToken(token: string | null | undefined): boolean {
  if (!token) {
    return true;
  }
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return /^(replace[-_]|pending[-_]bootstrap|changeme|placeholder|<)/i.test(trimmed);
}

@Injectable()
export class GiteaApiService {
  private readonly logger = new Logger(GiteaApiService.name);
  private readonly internalUrl: string;
  private readonly publicUrl: string;
  private cachedMintedAdminToken: string | null = null;
  private inflightTokenMintPromise: Promise<string> | null = null;
  private readonly activeTokenRotations = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(RedisService) private readonly redisService?: RedisService,
  ) {
    this.internalUrl = (
      process.env.GITEA_INTERNAL_URL ??
      process.env.GITEA_URL ??
      'http://localhost:3002'
    ).replace(/\/+$/, '');
    this.publicUrl = (process.env.GITEA_PUBLIC_URL ?? 'http://localhost:3002').replace(/\/+$/, '');
  }

  getInternalBaseUrl(): string {
    return this.internalUrl;
  }

  getPublicBaseUrl(): string {
    return (process.env.GITEA_PUBLIC_URL ?? this.publicUrl).replace(/\/+$/, '');
  }

  buildPublicSshUrl(repoOwner: string, repoName: string): string {
    return formatGiteaPublicSshUrl(repoOwner, repoName, {
      sshBaseUrl: process.env.GITEA_SSH_BASE_URL ?? null,
      sshDomain: process.env.GITEA_SSH_DOMAIN ?? null,
      publicUrl: this.getPublicBaseUrl(),
      sshPort: process.env.GITEA_SSH_PORT ?? '2222',
    });
  }

  private generateRandomGiteaPassword(): string {
    return `${crypto.randomBytes(24).toString('base64url')}A1!z`;
  }

  private getAdminCredentials(): { readonly username: string; readonly password: string } {
    const username =
      process.env.GITEA_ADMIN_USERNAME?.trim() || DEFAULT_GITEA_ADMIN_USERNAME;
    const password =
      process.env.GITEA_ADMIN_PASSWORD?.trim() || DEFAULT_GITEA_ADMIN_PASSWORD;
    return { username, password };
  }

  private buildBasicAuthHeader(): string {
    const { username, password } = this.getAdminCredentials();
    return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
  }

  /**
   * Resolves the bootstrapped Gitea admin token from env, `/gitea-bootstrap/gitea_token`,
   * `SystemSetting('gitea.adminToken')`, or auto-mints via Gitea Admin Basic Auth when
   * running on the host with a `.env.example` placeholder token.
   */
  async resolveAdminToken(): Promise<string> {
    const envToken = process.env.GITEA_ADMIN_TOKEN?.trim();
    if (envToken && !isPlaceholderGiteaToken(envToken)) {
      return envToken;
    }

    const bootstrapFilePath = '/gitea-bootstrap/gitea_token';
    try {
      if (fs.existsSync(bootstrapFilePath)) {
        const fileToken = fs.readFileSync(bootstrapFilePath, 'utf8').trim();
        if (fileToken.length > 0 && !isPlaceholderGiteaToken(fileToken)) {
          return fileToken;
        }
      }
    } catch {
      // Ignore filesystem probe failure outside container
    }

    if (this.cachedMintedAdminToken && !isPlaceholderGiteaToken(this.cachedMintedAdminToken)) {
      return this.cachedMintedAdminToken;
    }

    try {
      const setting = await this.prisma.systemSetting?.findUnique?.({
        where: { key: 'gitea.adminToken' },
        select: { valueJson: true },
      });
      if (setting && setting.valueJson !== null) {
        const decoded = decryptSettingSecretPayload(setting.valueJson);
        if (typeof decoded === 'string' && !isPlaceholderGiteaToken(decoded)) {
          return decoded.trim();
        }
        if (decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)) {
          const record = decoded as Record<string, unknown>;
          if (
            typeof record.token === 'string' &&
            !isPlaceholderGiteaToken(record.token)
          ) {
            return record.token.trim();
          }
        }
      }
    } catch {
      // Ignore DB lookup errors in isolated unit tests
    }

    return this.mintAdminTokenViaBasicAuth();
  }

  private async mintAdminTokenViaBasicAuth(): Promise<string> {
    if (this.inflightTokenMintPromise) {
      return this.inflightTokenMintPromise;
    }

    const promise = (async (): Promise<string> => {
      try {
        const { username } = this.getAdminCredentials();
        const basicAuth = this.buildBasicAuthHeader();
        const tokenName = `smart-lms-host-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const resp = await fetch(
          `${this.internalUrl}/api/v1/users/${encodeURIComponent(username)}/tokens`,
          {
            method: 'POST',
            headers: {
              Authorization: basicAuth,
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              name: tokenName,
              scopes: ['all'],
            }),
            signal: AbortSignal.timeout(5000),
          },
        );

        if (!resp.ok) {
          return '';
        }

        const data = (await resp.json()) as GiteaAccessTokenApiResponse;
        const minted = data.sha1?.trim() ?? '';
        if (minted.length > 0 && !isPlaceholderGiteaToken(minted)) {
          this.cachedMintedAdminToken = minted;
          try {
            const encryptedPayload = encryptSettingSecretPayload({ token: minted });
            await this.prisma.systemSetting?.updateMany?.({
              where: { key: 'gitea.adminToken' },
              data: {
                isSecret: true,
                valueJson: encryptedPayload as unknown as Record<string, never>,
              },
            });
          } catch {
            // Ignore best-effort SystemSetting cache write failure
          }
          return minted;
        }
        return '';
      } catch {
        return '';
      }
    })().finally(() => {
      this.inflightTokenMintPromise = null;
    });

    this.inflightTokenMintPromise = promise;
    return promise;
  }

  async resolveAdminAuthHeader(): Promise<string> {
    const token = await this.resolveAdminToken();
    if (token && !isPlaceholderGiteaToken(token)) {
      return `token ${token}`;
    }
    return this.buildBasicAuthHeader();
  }

  /**
   * Idempotently bootstraps `lms-templates/cs301-starter` (`template: true`, `index.js`,
   * `test.js`, `package.json`, `README.md`) when missing on a fresh clone/host setup.
   */
  async ensureDefaultStarterTemplateBootstrapped(): Promise<void> {
    const authHeader = await this.resolveAdminAuthHeader();
    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const orgCheck = await fetch(`${this.internalUrl}/api/v1/orgs/lms-templates`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (orgCheck.status === 404) {
      await fetch(`${this.internalUrl}/api/v1/orgs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: 'lms-templates',
          full_name: 'Smart LMS Starter Templates',
          visibility: 'public',
          repo_admin_change_team_access: true,
        }),
        signal: AbortSignal.timeout(8000),
      });
    }

    const repoCheck = await fetch(
      `${this.internalUrl}/api/v1/repos/lms-templates/cs301-starter`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

    if (repoCheck.status === 404) {
      await fetch(`${this.internalUrl}/api/v1/orgs/lms-templates/repos`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'cs301-starter',
          description: 'CS301 Distributed Systems Node.js Starter Template',
          private: false,
          auto_init: true,
          default_branch: 'main',
          template: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    }

    await fetch(`${this.internalUrl}/api/v1/repos/lms-templates/cs301-starter`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        template: true,
        default_branch: 'main',
      }),
      signal: AbortSignal.timeout(8000),
    });

    const starterFiles: ReadonlyArray<{
      readonly path: string;
      readonly content: string;
    }> = [
      {
        path: 'index.js',
        content: 'function sum(a, b) {\n  return a + b;\n}\n\nmodule.exports = { sum };\n',
      },
      {
        path: 'test.js',
        content:
          'const assert = require("node:assert/strict");\nconst { sum } = require("./index");\nassert.equal(sum(2, 3), 5);\nconsole.log("STARTER_SELF_CHECK_OK");\n',
      },
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: 'cs301-starter',
            version: '1.0.0',
            main: 'index.js',
            scripts: { test: 'node test.js' },
          },
          null,
          2,
        ),
      },
      {
        path: 'README.md',
        content: '# CS301 Starter Workspace\n\nImplement `sum(a, b)` in `index.js`.\n',
      },
    ];

    for (const file of starterFiles) {
      const fileCheck = await fetch(
        `${this.internalUrl}/api/v1/repos/lms-templates/cs301-starter/contents/${file.path}?ref=main`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000),
        },
      );
      if (fileCheck.status === 404) {
        await fetch(
          `${this.internalUrl}/api/v1/repos/lms-templates/cs301-starter/contents/${file.path}`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              message: `chore: seed starter ${file.path}`,
              content: Buffer.from(file.content, 'utf8').toString('base64'),
              branch: 'main',
            }),
            signal: AbortSignal.timeout(8000),
          },
        );
      }
    }
  }

  private isGiteaAdminAccount(
    giteaUser: GiteaUserApiResponse,
    fallbackLogin?: string,
  ): boolean {
    if (giteaUser.is_admin === true) {
      return true;
    }
    const adminUsernameLc = this.getAdminCredentials().username.trim().toLowerCase();
    const resolvedLogin = (
      giteaUser.login ??
      giteaUser.username ??
      fallbackLogin ??
      ''
    )
      .trim()
      .toLowerCase();
    return resolvedLogin.length > 0 && resolvedLogin === adminUsernameLc;
  }

  private async findLinkedGiteaOAuthProviderId(
    userId: string,
  ): Promise<string | null> {
    try {
      const linked = await this.prisma.oAuthAccount?.findFirst?.({
        where: { userId, provider: 'GITEA' },
        select: { providerAccountId: true },
      });
      const providerId = linked?.providerAccountId?.trim() ?? '';
      return providerId.length > 0 ? providerId : null;
    } catch {
      return null;
    }
  }

  /**
   * Ensures an LMS User has a collision-free and identity-verified Gitea account, checking
   * BOTH PostgreSQL (`User.giteaUsername` / `User.giteaUserId`) AND live Gitea
   * (`/api/v1/users/{username}` + `/api/v1/orgs/{username}`). For pre-existing
   * `User.giteaUsername`, strictly verifies numeric `giteaUserId`, non-admin status,
   * cross-user DB uniqueness, and email/OAuth identity before returning.
   */
  async ensureCollisionFreeLmsGiteaAccount(
    userId: string,
  ): Promise<ResolvedLmsGiteaAccount> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        institutionalCode: true,
        giteaUsername: true,
        giteaUserId: true,
      },
    });

    const authHeader = await this.resolveAdminAuthHeader();
    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const normalizedEmail = user.email.trim().toLowerCase();
    const existingUsername = user.giteaUsername?.trim() ?? '';

    if (existingUsername.length > 0) {
      const otherUsernameOwner = await this.prisma.user.findFirst({
        where: {
          giteaUsername: existingUsername,
          NOT: { id: user.id },
        },
        select: { id: true },
      });
      if (otherUsernameOwner) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Gitea username '${existingUsername}' is already bound to another LMS user`,
        });
      }

      const linkedGiteaOAuthId = await this.findLinkedGiteaOAuthProviderId(user.id);

      const orgResp = await fetch(
        `${this.internalUrl}/api/v1/orgs/${encodeURIComponent(existingUsername)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
      );
      if (orgResp.ok) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Pre-configured Gitea username '${existingUsername}' collides with an existing Gitea organization`,
        });
      }
      if (orgResp.status !== 404) {
        throw new BadGatewayException({
          errorCode: 'GITEA_ORG_LOOKUP_FAILED',
          message: `Failed checking Gitea organization status for '${existingUsername}' (${orgResp.status})`,
        });
      }

      const userResp = await fetch(
        `${this.internalUrl}/api/v1/users/${encodeURIComponent(existingUsername)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
      );

      if (userResp.ok) {
        const liveUser = (await userResp.json()) as GiteaUserApiResponse;
        const liveId = extractPositiveIntId(liveUser.id);
        if (liveId === null) {
          throw new BadGatewayException({
            errorCode: 'GITEA_USER_LOOKUP_FAILED',
            message: `Gitea returned an invalid numeric user ID for '${existingUsername}'`,
          });
        }

        const liveLogin = (liveUser.login ?? liveUser.username ?? '').trim();
        if (liveLogin.length > 0 && liveLogin.toLowerCase() !== existingUsername.toLowerCase()) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Live Gitea login '${liveLogin}' does not match expected '${existingUsername}'`,
          });
        }

        if (this.isGiteaAdminAccount(liveUser, existingUsername)) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Gitea administrator account '${existingUsername}' cannot be bound as a student/teacher collaborator`,
          });
        }

        const otherIdOwner = await this.prisma.user.findFirst({
          where: {
            giteaUserId: liveId,
            NOT: { id: user.id },
          },
          select: { id: true },
        });
        if (otherIdOwner) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Gitea user ID ${liveId} ('${existingUsername}') is already bound to another LMS user`,
          });
        }

        if (user.giteaUserId !== null && user.giteaUserId !== liveId) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Stored giteaUserId (${user.giteaUserId}) does not match live Gitea user ID (${liveId}) for '${existingUsername}'`,
          });
        }

        const liveEmail = (liveUser.email ?? '').trim().toLowerCase();
        const emailMatches = liveEmail.length > 0 && liveEmail === normalizedEmail;
        const oauthMatches =
          linkedGiteaOAuthId !== null && linkedGiteaOAuthId === String(liveId);
        if (!emailMatches && !oauthMatches) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Live Gitea account '${existingUsername}' (id=${liveId}) does not match LMS user email or verified Gitea OAuth binding`,
          });
        }

        if (user.giteaUserId === null) {
          try {
            await this.prisma.user.update({
              where: { id: user.id },
              data: { giteaUserId: liveId },
            });
          } catch (err) {
            if (isPrismaUniqueConstraintViolation(err)) {
              throw new ConflictException({
                errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
                message: `Gitea user ID ${liveId} was concurrently claimed by another LMS user`,
              });
            }
            throw err;
          }
        }

        return {
          userId: user.id,
          email: user.email,
          giteaUsername: existingUsername,
          giteaUserId: liveId,
        };
      }

      if (userResp.status !== 404) {
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_LOOKUP_FAILED',
          message: `Failed checking Gitea user '${existingUsername}' (${userResp.status})`,
        });
      }

      // Live Gitea returned 404 for existingUsername
      if (user.giteaUserId !== null) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Bound Gitea account '${existingUsername}' (giteaUserId=${user.giteaUserId}) is missing or renamed in Gitea; refusing silent recreation`,
        });
      }

      const existingLc = existingUsername.toLowerCase();
      if (
        GITEA_RESERVED_USERNAMES.has(existingLc) ||
        existingLc === this.getAdminCredentials().username.trim().toLowerCase()
      ) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Pre-configured giteaUsername '${existingUsername}' is a reserved or administrative Gitea identifier`,
        });
      }

      const randomPassword = this.generateRandomGiteaPassword();
      const createExistingResp = await fetch(`${this.internalUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: existingUsername,
          email: user.email,
          full_name: user.fullName || existingUsername,
          password: randomPassword,
          must_change_password: false,
          send_notify: false,
          visibility: 'public',
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (createExistingResp.status === 422) {
        const errBody = await createExistingResp.text().catch(() => '');
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Cannot provision pre-configured Gitea user '${existingUsername}' due to Gitea identity conflict: ${errBody.slice(0, 200)}`,
        });
      }

      if (!createExistingResp.ok) {
        const errBody = await createExistingResp.text().catch(() => '');
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_CREATE_FAILED',
          message: `Failed creating Gitea user '${existingUsername}' (${createExistingResp.status}): ${errBody.slice(0, 200)}`,
        });
      }

      const createdExisting = (await createExistingResp.json()) as GiteaUserApiResponse;
      const createdExistingId = extractPositiveIntId(createdExisting.id);
      if (createdExistingId === null) {
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_CREATE_FAILED',
          message: `Gitea did not return a valid numeric ID when creating '${existingUsername}'`,
        });
      }

      try {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { giteaUserId: createdExistingId },
        });
      } catch (err) {
        if (isPrismaUniqueConstraintViolation(err)) {
          throw new ConflictException({
            errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
            message: `Gitea user ID ${createdExistingId} collided with another LMS user record`,
          });
        }
        throw err;
      }

      return {
        userId: user.id,
        email: user.email,
        giteaUsername: existingUsername,
        giteaUserId: createdExistingId,
        wasNewlyCreated: true,
      };
    }

    const baseSlug = deriveBaseGiteaUsername({
      institutionalCode: user.institutionalCode,
      email: user.email,
    });
    const candidates = buildGiteaUsernameCandidates(baseSlug, user.id);

    for (const candidate of candidates) {
      // 1. Check PostgreSQL for another LMS User already owning this giteaUsername
      const dbCollision = await this.prisma.user.findFirst({
        where: {
          giteaUsername: candidate,
          NOT: { id: user.id },
        },
        select: { id: true },
      });
      if (dbCollision) {
        continue;
      }

      // 2. Check live Gitea organizations (/api/v1/orgs/{candidate})
      const orgResp = await fetch(
        `${this.internalUrl}/api/v1/orgs/${encodeURIComponent(candidate)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
      );
      if (orgResp.ok) {
        // Never collide with an existing Gitea organization
        continue;
      }
      if (orgResp.status !== 404) {
        throw new BadGatewayException({
          errorCode: 'GITEA_ORG_LOOKUP_FAILED',
          message: `Failed checking Gitea organization availability for '${candidate}' (${orgResp.status})`,
        });
      }

      // 3. Check live Gitea users (/api/v1/users/{candidate})
      const userResp = await fetch(
        `${this.internalUrl}/api/v1/users/${encodeURIComponent(candidate)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
      );

      if (userResp.ok) {
        const giteaUser = (await userResp.json()) as GiteaUserApiResponse;
        const giteaEmail = giteaUser.email?.trim().toLowerCase() ?? '';
        const giteaUserId = extractPositiveIntId(giteaUser.id);

        if (
          giteaUserId !== null &&
          !this.isGiteaAdminAccount(giteaUser, candidate) &&
          giteaEmail.length > 0 &&
          giteaEmail === normalizedEmail
        ) {
          const idOwnerCollision = await this.prisma.user.findFirst({
            where: {
              OR: [{ giteaUsername: candidate }, { giteaUserId }],
              NOT: { id: user.id },
            },
            select: { id: true },
          });

          if (!idOwnerCollision) {
            try {
              const linked = await this.prisma.user.update({
                where: { id: user.id },
                data: {
                  giteaUsername: candidate,
                  giteaUserId,
                },
                select: { giteaUsername: true, giteaUserId: true },
              });
              return {
                userId: user.id,
                email: user.email,
                giteaUsername: linked.giteaUsername ?? candidate,
                giteaUserId: linked.giteaUserId ?? giteaUserId,
              };
            } catch (err) {
              if (isPrismaUniqueConstraintViolation(err)) {
                const refreshed = await this.prisma.user.findUnique({
                  where: { id: user.id },
                  select: { giteaUsername: true, giteaUserId: true },
                });
                if (refreshed?.giteaUsername && refreshed.giteaUserId !== null) {
                  return {
                    userId: user.id,
                    email: user.email,
                    giteaUsername: refreshed.giteaUsername,
                    giteaUserId: refreshed.giteaUserId,
                  };
                }
                continue;
              }
              throw err;
            }
          }
        }

        // Different email, admin account, or Gitea user ID already owned by another LMS user -> never hijack!
        continue;
      }

      if (userResp.status !== 404) {
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_LOOKUP_FAILED',
          message: `Failed checking Gitea user availability for '${candidate}' (${userResp.status})`,
        });
      }

      // 4. Candidate is 100% free in both PostgreSQL & Gitea -> create Gitea user
      const randomPassword = this.generateRandomGiteaPassword();
      const createResp = await fetch(`${this.internalUrl}/api/v1/admin/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: candidate,
          email: user.email,
          full_name: user.fullName || candidate,
          password: randomPassword,
          must_change_password: false,
          send_notify: false,
          visibility: 'public',
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (createResp.status === 422) {
        const errBody = await createResp.text();
        // If Gitea already has another account with this exact email, verify if unowned and linkable
        if (/e-?mail/i.test(errBody)) {
          const linkedExisting = await this.tryLinkExistingGiteaUserByEmail(
            user.id,
            user.email,
            normalizedEmail,
            headers,
          );
          if (linkedExisting) {
            return linkedExisting;
          }
        }
        // Username race in Gitea -> advance to next deterministic suffix candidate
        continue;
      }

      if (!createResp.ok) {
        const errBody = await createResp.text();
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_CREATE_FAILED',
          message: `Failed creating Gitea user '${candidate}' (${createResp.status}): ${errBody.slice(0, 200)}`,
        });
      }

      const createdGiteaUser = (await createResp.json()) as GiteaUserApiResponse;
      const createdId = extractPositiveIntId(createdGiteaUser.id);
      if (createdId === null) {
        throw new BadGatewayException({
          errorCode: 'GITEA_USER_CREATE_FAILED',
          message: `Gitea did not return a valid numeric ID when creating '${candidate}'`,
        });
      }

      try {
        const updated = await this.prisma.user.update({
          where: { id: user.id },
          data: {
            giteaUsername: candidate,
            giteaUserId: createdId,
          },
          select: { giteaUsername: true, giteaUserId: true },
        });
        return {
          userId: user.id,
          email: user.email,
          giteaUsername: updated.giteaUsername ?? candidate,
          giteaUserId: updated.giteaUserId ?? createdId,
          wasNewlyCreated: true,
        };
      } catch (err) {
        if (isPrismaUniqueConstraintViolation(err)) {
          const refreshed = await this.prisma.user.findUnique({
            where: { id: user.id },
            select: { giteaUsername: true, giteaUserId: true },
          });
          if (refreshed?.giteaUsername && refreshed.giteaUserId !== null) {
            await fetch(
              `${this.internalUrl}/api/v1/admin/users/${encodeURIComponent(candidate)}`,
              {
                method: 'DELETE',
                headers,
                signal: AbortSignal.timeout(6000),
              },
            ).catch(() => undefined);
            return {
              userId: user.id,
              email: user.email,
              giteaUsername: refreshed.giteaUsername,
              giteaUserId: refreshed.giteaUserId,
            };
          }
          await fetch(
            `${this.internalUrl}/api/v1/admin/users/${encodeURIComponent(candidate)}`,
            {
              method: 'DELETE',
              headers,
              signal: AbortSignal.timeout(6000),
            },
          ).catch(() => undefined);
          continue;
        }
        throw err;
      }
    }

    throw new BadGatewayException({
      errorCode: 'GITEA_USERNAME_EXHAUSTED',
      message: 'Unable to allocate a collision-free Gitea username after exhausting deterministic suffixes',
    });
  }

  private async tryLinkExistingGiteaUserByEmail(
    userId: string,
    rawUserEmail: string,
    normalizedEmail: string,
    headers: Record<string, string>,
  ): Promise<ResolvedLmsGiteaAccount | null> {
    try {
      const searchResp = await fetch(
        `${this.internalUrl}/api/v1/users/search?q=${encodeURIComponent(normalizedEmail)}&limit=20`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
      );
      if (!searchResp.ok) {
        return null;
      }
      const payload = (await searchResp.json()) as {
        readonly data?: ReadonlyArray<GiteaUserApiResponse>;
      };
      const match = (payload.data ?? []).find(
        (u) => (u.email?.trim().toLowerCase() ?? '') === normalizedEmail,
      );
      const matchLogin = (match?.login ?? match?.username ?? '').trim();
      const matchId = extractPositiveIntId(match?.id);
      if (
        !match ||
        !matchLogin ||
        matchId === null ||
        this.isGiteaAdminAccount(match, matchLogin)
      ) {
        return null;
      }

      const dbCollision = await this.prisma.user.findFirst({
        where: {
          OR: [{ giteaUsername: matchLogin }, { giteaUserId: matchId }],
          NOT: { id: userId },
        },
        select: { id: true },
      });
      if (dbCollision) {
        return null;
      }

      const linked = await this.prisma.user.update({
        where: { id: userId },
        data: {
          giteaUsername: matchLogin,
          giteaUserId: matchId,
        },
        select: { giteaUsername: true, giteaUserId: true },
      });
      return {
        userId,
        email: rawUserEmail,
        giteaUsername: linked.giteaUsername ?? matchLogin,
        giteaUserId: linked.giteaUserId ?? matchId,
      };
    } catch {
      return null;
    }
  }

  /**
   * Shared immutable Gitea identity verifier used before BOTH:
   *  - `PUT /api/v1/repos/{owner}/{repo}/collaborators/{username}` (`write`)
   *  - `POST /api/v1/users/{username}/tokens` (scoped Git HTTPS PAT issuance/rotation)
   */
  private async verifyLiveGiteaUserIdentity(
    cleanUser: string,
    adminAuthHeader: string,
    expectedIdentity?: ExpectedGiteaCollaboratorIdentity | null,
    contextLabel = 'collaborator grant',
  ): Promise<{
    readonly expectedUserId?: string;
    readonly expectedGiteaUserId: number;
    readonly expectedEmail: string;
    readonly liveUser: GiteaUserApiResponse;
  }> {
    let expectedUserId = expectedIdentity?.userId;
    let expectedGiteaUserId = extractPositiveIntId(expectedIdentity?.giteaUserId);
    let expectedEmail = expectedIdentity?.email?.trim() ?? '';

    if (!expectedIdentity) {
      const dbUser = await this.prisma.user?.findUnique?.({
        where: { giteaUsername: cleanUser },
        select: { id: true, email: true, giteaUserId: true },
      });
      if (!dbUser || dbUser.giteaUserId === null || !dbUser.email.trim()) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Cannot perform ${contextLabel} for '${cleanUser}': LMS user lacks a verified bound giteaUserId`,
        });
      }
      expectedUserId = dbUser.id;
      expectedGiteaUserId = extractPositiveIntId(dbUser.giteaUserId);
      expectedEmail = dbUser.email.trim();
    }

    if (expectedGiteaUserId === null || expectedEmail.length === 0) {
      throw new ConflictException({
        errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
        message: `Cannot perform ${contextLabel} for '${cleanUser}': expected Gitea identity is incomplete`,
      });
    }

    const userCheck = await fetch(
      `${this.internalUrl}/api/v1/users/${encodeURIComponent(cleanUser)}`,
      {
        method: 'GET',
        headers: {
          Authorization: adminAuthHeader,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      },
    );
    if (userCheck.status === 404) {
      throw new ConflictException({
        errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
        message: `Cannot perform ${contextLabel}: Gitea user '${cleanUser}' does not exist in Gitea`,
      });
    }
    if (!userCheck.ok) {
      throw new BadGatewayException({
        errorCode: 'GITEA_USER_LOOKUP_FAILED',
        message: `Failed verifying Gitea user '${cleanUser}' prior to ${contextLabel} (${userCheck.status})`,
      });
    }

    const liveUser = (await userCheck.json()) as GiteaUserApiResponse;
    const liveId = extractPositiveIntId(liveUser.id);
    const liveLogin = (liveUser.login ?? liveUser.username ?? '').trim();
    const liveEmail = (liveUser.email ?? '').trim().toLowerCase();
    const normalizedExpectedEmail = expectedEmail.toLowerCase();

    if (
      liveId === null ||
      liveId !== expectedGiteaUserId ||
      this.isGiteaAdminAccount(liveUser, cleanUser) ||
      liveLogin.length === 0 ||
      liveLogin.toLowerCase() !== cleanUser.toLowerCase()
    ) {
      throw new ConflictException({
        errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
        message: `Pre-${contextLabel} Gitea identity verification failed for '${cleanUser}' (expected id=${expectedGiteaUserId}, got id=${String(liveId)})`,
      });
    }

    let identityVerified = liveEmail.length > 0 && liveEmail === normalizedExpectedEmail;
    if (!identityVerified && expectedUserId) {
      const linkedOAuthId = await this.findLinkedGiteaOAuthProviderId(expectedUserId);
      identityVerified = linkedOAuthId !== null && linkedOAuthId === String(liveId);
    }
    if (!identityVerified) {
      throw new ConflictException({
        errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
        message: `Pre-${contextLabel} Gitea email/OAuth verification failed for '${cleanUser}'`,
      });
    }

    if (expectedUserId && this.prisma.user?.findFirst) {
      const crossUserCollision = await this.prisma.user.findFirst({
        where: {
          OR: [{ giteaUsername: cleanUser }, { giteaUserId: liveId }],
          NOT: { id: expectedUserId },
        },
        select: { id: true },
      });
      if (crossUserCollision) {
        throw new ConflictException({
          errorCode: 'GITEA_USER_IDENTITY_MISMATCH',
          message: `Gitea identity '${cleanUser}' (id=${liveId}) collides with another LMS user`,
        });
      }
    }

    return {
      expectedUserId,
      expectedGiteaUserId,
      expectedEmail,
      liveUser,
    };
  }

  async ensureRepositoryWriteCollaborator(
    repoOwner: string,
    repoName: string,
    giteaUsername: string,
    expectedIdentity?: ExpectedGiteaCollaboratorIdentity | null,
  ): Promise<void> {
    const cleanUser = giteaUsername.trim();
    if (!cleanUser) {
      return;
    }

    const authHeader = await this.resolveAdminAuthHeader();
    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    await this.verifyLiveGiteaUserIdentity(
      cleanUser,
      authHeader,
      expectedIdentity,
      'collaborator grant',
    );

    const collaboratorResp = await fetch(
      `${this.internalUrl}/api/v1/repos/${encodeURIComponent(repoOwner)}/${encodeURIComponent(repoName)}/collaborators/${encodeURIComponent(cleanUser)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({ permission: 'write' }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!collaboratorResp.ok) {
      const errBody = await collaboratorResp.text().catch(() => '');
      throw new BadGatewayException({
        errorCode: 'GITEA_COLLABORATOR_GRANT_FAILED',
        message: `Failed granting write collaborator permission to '${cleanUser}' on '${repoOwner}/${repoName}' (${collaboratorResp.status}): ${errBody.slice(0, 200)}`,
      });
    }
  }

  /**
   * Mints (or rotates) a scoped one-time Gitea Personal Access Token
   * (`scopes: ["write:repository", "read:user"]`) for a verified non-admin student:
   *  1. Re-verifies immutable `giteaUserId`, login, non-admin flag, email/OAuth, and DB uniqueness.
   *  2. Acquires a per-user rotation lock (in-process + Redis `SET NX EX` with Lua release)
   *     to prevent concurrent token rotation races.
   *  3. Fail-closed revocation: aborts WITHOUT minting if listing tokens or revoking any
   *     existing `smart-lms-git-https*` token fails.
   *  4. NEVER persists or logs the raw token.
   */
  async issueScopedStudentGitHttpToken(
    giteaUsername: string,
    expectedIdentity?: ExpectedGiteaCollaboratorIdentity | null,
  ): Promise<string> {
    const cleanUser = giteaUsername.trim();
    if (!cleanUser) {
      throw new BadRequestException({
        errorCode: 'GITEA_USERNAME_MISSING',
        message: 'Cannot issue Git HTTPS token for an empty Gitea username',
      });
    }

    const adminAuthHeader = await this.resolveAdminAuthHeader();
    const verified = await this.verifyLiveGiteaUserIdentity(
      cleanUser,
      adminAuthHeader,
      expectedIdentity,
      'Git HTTPS token issuance',
    );

    const lockKey = verified.expectedUserId
      ? `lock:gitea-pat:${verified.expectedUserId}`
      : `lock:gitea-pat:gitea:${verified.expectedGiteaUserId}`;

    if (this.activeTokenRotations.has(lockKey)) {
      throw new ConflictException({
        errorCode: 'GITEA_TOKEN_ROTATION_IN_PROGRESS',
        message: `A Git HTTPS token rotation is already in progress for '${cleanUser}'. Please retry shortly.`,
      });
    }
    this.activeTokenRotations.add(lockKey);

    const lockNonce = crypto.randomBytes(16).toString('hex');
    let redisLockAcquired = false;

    try {
      if (this.redisService) {
        redisLockAcquired = await this.redisService.setNx(lockKey, lockNonce, 15);
        if (!redisLockAcquired) {
          throw new ConflictException({
            errorCode: 'GITEA_TOKEN_ROTATION_IN_PROGRESS',
            message: `A Git HTTPS token rotation is already in progress for '${cleanUser}'. Please retry shortly.`,
          });
        }
      }

      const tokensEndpoint = `${this.internalUrl}/api/v1/users/${encodeURIComponent(cleanUser)}/tokens`;
      const basicSudoHeaders: Record<string, string> = {
        Authorization: this.buildBasicAuthHeader(),
        Sudo: cleanUser,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      const fallbackTokenSudoHeaders: Record<string, string> = {
        Authorization: adminAuthHeader,
        Sudo: cleanUser,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };

      // Gitea 1.22 requires Admin Basic Auth + Sudo on /api/v1/users/{username}/tokens;
      // fall back to Admin Token + Sudo only if Basic Auth returns 401/403 in mocked environments.
      let activeSudoHeaders = basicSudoHeaders;
      let listResp = await fetch(tokensEndpoint, {
        method: 'GET',
        headers: activeSudoHeaders,
        signal: AbortSignal.timeout(6000),
      });

      if (
        (listResp.status === 401 || listResp.status === 403) &&
        adminAuthHeader !== basicSudoHeaders.Authorization
      ) {
        activeSudoHeaders = fallbackTokenSudoHeaders;
        listResp = await fetch(tokensEndpoint, {
          method: 'GET',
          headers: activeSudoHeaders,
          signal: AbortSignal.timeout(6000),
        });
      }

      // Fail-closed: NEVER mint a new token if we cannot inspect existing tokens to revoke them
      if (!listResp.ok) {
        throw new BadGatewayException({
          errorCode: 'GITEA_TOKEN_LIST_FAILED',
          message: `Failed listing existing Gitea tokens for '${cleanUser}' prior to rotation (${listResp.status})`,
        });
      }

      const existingTokens = (await listResp.json()) as unknown;
      if (!Array.isArray(existingTokens)) {
        throw new BadGatewayException({
          errorCode: 'GITEA_TOKEN_LIST_FAILED',
          message: `Gitea returned invalid token list payload for '${cleanUser}'`,
        });
      }

      for (const rawTok of existingTokens) {
        const tok = rawTok as GiteaAccessTokenApiResponse;
        const tokName = tok.name?.trim() ?? '';
        const tokId = extractPositiveIntId(tok.id);
        if (tokName.startsWith('smart-lms-git-https')) {
          if (tokId === null) {
            throw new BadGatewayException({
              errorCode: 'GITEA_TOKEN_REVOKE_FAILED',
              message: `Existing token '${tokName}' for '${cleanUser}' lacks a valid numeric ID; aborting rotation`,
            });
          }
          let delResp: Response;
          try {
            delResp = await fetch(`${tokensEndpoint}/${tokId}`, {
              method: 'DELETE',
              headers: activeSudoHeaders,
              signal: AbortSignal.timeout(6000),
            });
          } catch (err) {
            throw new BadGatewayException({
              errorCode: 'GITEA_TOKEN_REVOKE_FAILED',
              message: `Failed revoking existing Git HTTPS token #${tokId} for '${cleanUser}': ${err instanceof Error ? err.message : 'network error'}`,
            });
          }
          if (!delResp.ok && delResp.status !== 404) {
            throw new BadGatewayException({
              errorCode: 'GITEA_TOKEN_REVOKE_FAILED',
              message: `Failed revoking existing Git HTTPS token #${tokId} for '${cleanUser}' (HTTP ${delResp.status})`,
            });
          }
        }
      }

      const tokenName = `smart-lms-git-https-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const createResp = await fetch(tokensEndpoint, {
        method: 'POST',
        headers: activeSudoHeaders,
        body: JSON.stringify({
          name: tokenName,
          scopes: ['write:repository', 'read:user'],
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (!createResp.ok) {
        throw new BadGatewayException({
          errorCode: 'GITEA_GIT_HTTP_TOKEN_MINT_FAILED',
          message: `Failed issuing scoped Gitea HTTPS token for '${cleanUser}' (${createResp.status})`,
        });
      }

      const createdPayload = (await createResp.json()) as GiteaAccessTokenApiResponse;
      const rawToken = createdPayload.sha1?.trim() ?? '';
      if (!rawToken || isPlaceholderGiteaToken(rawToken)) {
        throw new BadGatewayException({
          errorCode: 'GITEA_GIT_HTTP_TOKEN_MINT_FAILED',
          message: `Gitea returned an empty token secret when issuing Git HTTPS token for '${cleanUser}'`,
        });
      }

      return rawToken;
    } finally {
      this.activeTokenRotations.delete(lockKey);
      if (redisLockAcquired && this.redisService) {
        const luaRelease =
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
        await this.redisService
          .getClient()
          .eval(luaRelease, 1, lockKey, lockNonce)
          .catch(() => undefined);
      }
    }
  }

  async checkHealth(): Promise<GiteaHealthStatus> {
    try {
      const healthResp = await fetch(`${this.internalUrl}/api/healthz`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });
      if (!healthResp.ok) {
        return {
          healthy: false,
          internalUrl: this.internalUrl,
          error: `healthz HTTP ${healthResp.status}`,
        };
      }

      let version: string | undefined;
      let adminUsername: string | undefined;
      const authHeader = await this.resolveAdminAuthHeader();

      if (authHeader) {
        const [verResp, userResp] = await Promise.all([
          fetch(`${this.internalUrl}/api/v1/version`, {
            headers: { Authorization: authHeader },
            signal: AbortSignal.timeout(5000),
          }),
          fetch(`${this.internalUrl}/api/v1/user`, {
            headers: { Authorization: authHeader },
            signal: AbortSignal.timeout(5000),
          }),
        ]);

        if (verResp.ok) {
          const verJson = (await verResp.json()) as GiteaVersionApiResponse;
          version = verJson.version;
        }
        if (userResp.ok) {
          const userJson = (await userResp.json()) as GiteaUserApiResponse;
          adminUsername = userJson.login ?? userJson.username;
        }
      }

      return {
        healthy: true,
        internalUrl: this.internalUrl,
        version,
        adminUsername,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown Gitea connectivity error';
      return {
        healthy: false,
        internalUrl: this.internalUrl,
        error: message,
      };
    }
  }

  /**
   * Verifies that the referenced Gitea starter repository exists and has `template: true`.
   */
  async verifyTemplateRepository(
    owner: string,
    repo: string,
  ): Promise<GiteaTemplateRepoMetadata> {
    const authHeader = await this.resolveAdminAuthHeader();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: authHeader,
    };

    const isCanonicalDefaultTemplate =
      owner.trim().toLowerCase() === 'lms-templates' &&
      repo.trim().toLowerCase() === 'cs301-starter';

    let resp = await fetch(
      `${this.internalUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

    if (resp.status === 404 && isCanonicalDefaultTemplate) {
      await this.ensureDefaultStarterTemplateBootstrapped();
      resp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000),
        },
      );
    }

    if (resp.status === 404) {
      throw new BadRequestException({
        errorCode: 'GITEA_TEMPLATE_NOT_FOUND',
        message: `Gitea template repository '${owner}/${repo}' does not exist`,
      });
    }

    if (!resp.ok) {
      throw new BadGatewayException({
        errorCode: 'GITEA_API_ERROR',
        message: `Failed inspecting Gitea template repository '${owner}/${repo}' (${resp.status})`,
      });
    }

    let data = (await resp.json()) as GiteaRepoApiResponse;
    if (data.template !== true && isCanonicalDefaultTemplate) {
      await this.ensureDefaultStarterTemplateBootstrapped();
      const patchedResp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000),
        },
      );
      if (patchedResp.ok) {
        data = (await patchedResp.json()) as GiteaRepoApiResponse;
      }
    }

    if (data.template !== true) {
      throw new BadRequestException({
        errorCode: 'GITEA_REPO_NOT_MARKED_TEMPLATE',
        message: `Repository '${owner}/${repo}' must have template=true enabled in Gitea`,
      });
    }

    return {
      id: data.id,
      owner: data.owner?.login ?? data.owner?.username ?? owner,
      name: data.name,
      isTemplate: true,
      defaultBranch: data.default_branch ?? 'main',
      cloneUrl:
        data.clone_url ?? `${this.publicUrl}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`,
    };
  }

  /**
   * Idempotently ensures a private Gitea organization exists for a CourseSection.
   */
  async ensureSectionOrganization(
    orgName: string,
    fullName?: string,
    description?: string,
  ): Promise<GiteaOrganizationSummary> {
    const normalizedOrg = orgName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '-');
    const authHeader = await this.resolveAdminAuthHeader();

    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const getResp = await fetch(
      `${this.internalUrl}/api/v1/orgs/${encodeURIComponent(normalizedOrg)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

    if (getResp.ok) {
      const existing = (await getResp.json()) as GiteaOrgApiResponse;
      return {
        id: existing.id,
        name: existing.name ?? existing.username ?? normalizedOrg,
        fullName: existing.full_name ?? fullName ?? normalizedOrg,
        visibility: existing.visibility ?? 'private',
      };
    }

    if (getResp.status !== 404) {
      const body = await getResp.text();
      throw new Error(`Gitea org lookup failed (${getResp.status}): ${body}`);
    }

    const createResp = await fetch(`${this.internalUrl}/api/v1/orgs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: normalizedOrg,
        full_name: fullName ?? normalizedOrg,
        description: description ?? 'Smart LMS Course Section Organization',
        visibility: 'private',
        repo_admin_change_team_access: true,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!createResp.ok) {
      const errBody = await createResp.text();
      this.logger.warn(`Failed creating Gitea org ${normalizedOrg}: ${errBody}`);
      throw new Error(`Gitea org creation failed (${createResp.status}): ${errBody}`);
    }

    const created = (await createResp.json()) as GiteaOrgApiResponse;
    return {
      id: created.id,
      name: created.name ?? created.username ?? normalizedOrg,
      fullName: created.full_name ?? fullName ?? normalizedOrg,
      visibility: created.visibility ?? 'private',
    };
  }

  /**
   * Generates a private student Gitea repository from the teacher's template,
   * grants student `write` collaborator permissions, and registers the HMAC push webhook.
   */
  async provisionStudentRepositoryFromTemplate(
    input: ProvisionStudentRepoInput,
  ): Promise<ProvisionedStudentRepoResult> {
    const authHeader = await this.resolveAdminAuthHeader();

    const normalizedOrg = input.targetOrg
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '-');
    const normalizedRepo = input.targetRepoName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '-')
      .slice(0, 100);

    await this.ensureSectionOrganization(normalizedOrg);

    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    let repoData: GiteaRepoApiResponse | null = null;

    const existingResp = await fetch(
      `${this.internalUrl}/api/v1/repos/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

    if (existingResp.ok) {
      repoData = (await existingResp.json()) as GiteaRepoApiResponse;
    } else if (existingResp.status === 404) {
      const isCanonicalDefaultTemplate =
        input.templateOwner.trim().toLowerCase() === 'lms-templates' &&
        input.templateRepo.trim().toLowerCase() === 'cs301-starter';

      let genResp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(input.templateOwner)}/${encodeURIComponent(input.templateRepo)}/generate`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            owner: normalizedOrg,
            name: normalizedRepo,
            description: 'Smart LMS Student Coding Assignment Workspace',
            private: true,
            git_content: true,
            default_branch: 'main',
          }),
          signal: AbortSignal.timeout(12_000),
        },
      );

      if ((genResp.status === 404 || genResp.status === 422) && isCanonicalDefaultTemplate) {
        await this.ensureDefaultStarterTemplateBootstrapped();
        genResp = await fetch(
          `${this.internalUrl}/api/v1/repos/${encodeURIComponent(input.templateOwner)}/${encodeURIComponent(input.templateRepo)}/generate`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              owner: normalizedOrg,
              name: normalizedRepo,
              description: 'Smart LMS Student Coding Assignment Workspace',
              private: true,
              git_content: true,
              default_branch: 'main',
            }),
            signal: AbortSignal.timeout(12_000),
          },
        );
      }

      if (!genResp.ok) {
        const errText = await genResp.text();
        throw new BadGatewayException({
          errorCode: 'GITEA_TEMPLATE_GENERATE_FAILED',
          message: `Failed generating student repository from '${input.templateOwner}/${input.templateRepo}' (${genResp.status}): ${errText.slice(0, 300)}`,
        });
      }

      repoData = (await genResp.json()) as GiteaRepoApiResponse;
    } else {
      const errText = await existingResp.text();
      throw new BadGatewayException(
        `Unexpected Gitea repository lookup status (${existingResp.status}): ${errText.slice(0, 200)}`,
      );
    }

    if (input.studentGiteaUsername && input.studentGiteaUsername.trim().length > 0) {
      const cleanStudentUser = input.studentGiteaUsername.trim();
      await this.ensureRepositoryWriteCollaborator(
        normalizedOrg,
        normalizedRepo,
        cleanStudentUser,
        input.studentGiteaIdentity ?? null,
      );
    }

    // Idempotently attach push webhook if not already registered
    const hooksListResp = await fetch(
      `${this.internalUrl}/api/v1/repos/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}/hooks`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

    let hookExists = false;
    if (hooksListResp.ok) {
      const hooks = (await hooksListResp.json()) as GiteaHookApiResponse[];
      hookExists = hooks.some((h) => h.config?.url === input.webhookUrl);
    }

    if (!hookExists) {
      const hookCreateResp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}/hooks`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'gitea',
            active: true,
            events: ['push'],
            config: {
              url: input.webhookUrl,
              content_type: 'json',
              secret: input.webhookSecret,
            },
          }),
          signal: AbortSignal.timeout(8000),
        },
      );

      if (!hookCreateResp.ok) {
        const errBody = await hookCreateResp.text();
        this.logger.warn(
          `Webhook creation returned ${hookCreateResp.status} on ${normalizedOrg}/${normalizedRepo}: ${errBody.slice(0, 200)}`,
        );
      }
    }

    const publicCloneUrl = `${this.getPublicBaseUrl()}/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}.git`;
    const sshUrl = this.buildPublicSshUrl(normalizedOrg, normalizedRepo);

    return {
      repoOwner: normalizedOrg,
      repoName: normalizedRepo,
      cloneUrl: publicCloneUrl,
      sshUrl,
      branch: repoData.default_branch ?? 'main',
    };
  }

  /**
   * Builds an internal clone URL for ephemeral worker shallow cloning without exposing
   * any token in environment variables. Caller MUST scrub via `redactCredentialsFromText`.
   */
  async buildInternalAuthenticatedCloneUrl(repoOwner: string, repoName: string): Promise<string> {
    const token = await this.resolveAdminToken();
    const { username, password } = this.getAdminCredentials();
    const parsedBase = new URL(this.internalUrl);
    const credentialSecret = token && !isPlaceholderGiteaToken(token) ? token : password;
    if (credentialSecret) {
      parsedBase.username = encodeURIComponent(username);
      parsedBase.password = encodeURIComponent(credentialSecret);
    }
    parsedBase.pathname = `/${encodeURIComponent(repoOwner)}/${encodeURIComponent(repoName)}.git`;
    return parsedBase.toString();
  }

  redactCredentialsFromText(raw: string): string {
    if (!raw) {
      return '';
    }
    return raw.replace(/https?:\/\/[^@\s/]+@/gi, 'http://[REDACTED]@');
  }

  /**
   * Constant-time HMAC-SHA256 verification for `X-Gitea-Signature` push webhooks.
   */
  verifyWebhookHmacSignature(
    rawPayload: Buffer | string,
    signatureHeader: string | undefined,
    secret: string,
  ): boolean {
    if (!signatureHeader || !secret) {
      return false;
    }
    const cleanHeader = signatureHeader.trim().replace(/^sha256=/i, '');
    if (!/^[0-9a-fA-F]{64}$/.test(cleanHeader)) {
      return false;
    }

    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(typeof rawPayload === 'string' ? Buffer.from(rawPayload, 'utf8') : rawPayload)
      .digest('hex');

    const actualBuf = Buffer.from(cleanHeader.toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');

    if (actualBuf.byteLength !== expectedBuf.byteLength) {
      return false;
    }

    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }
}
