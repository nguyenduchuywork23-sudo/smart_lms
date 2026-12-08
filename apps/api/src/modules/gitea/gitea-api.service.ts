import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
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

export interface ProvisionStudentRepoInput {
  readonly templateOwner: string;
  readonly templateRepo: string;
  readonly targetOrg: string;
  readonly targetRepoName: string;
  readonly studentGiteaUsername?: string | null;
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
  readonly login?: string;
  readonly username?: string;
}

interface GiteaAccessTokenApiResponse {
  readonly id?: number;
  readonly name?: string;
  readonly sha1?: string;
}

const DEFAULT_GITEA_ADMIN_USERNAME = 'lms-gitea-admin';
const DEFAULT_GITEA_ADMIN_PASSWORD = 'SmartLmsGiteaAdmin2026!';
const DEFAULT_LMS_SEED_PASSWORD = 'SmartLms@2026!';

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

  constructor(private readonly prisma: PrismaService) {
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
    return this.publicUrl;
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
      if (
        setting &&
        typeof setting.valueJson === 'string' &&
        !isPlaceholderGiteaToken(setting.valueJson)
      ) {
        return setting.valueJson.trim();
      }
      if (
        setting &&
        setting.valueJson !== null &&
        typeof setting.valueJson === 'object' &&
        !Array.isArray(setting.valueJson)
      ) {
        const record = setting.valueJson as Record<string, unknown>;
        if (
          typeof record.token === 'string' &&
          !isPlaceholderGiteaToken(record.token)
        ) {
          return record.token.trim();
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
            await this.prisma.systemSetting?.updateMany?.({
              where: { key: 'gitea.adminToken' },
              data: { valueJson: { token: minted } },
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

  private async ensureLmsGiteaUserExists(
    giteaUsername: string,
    headers: Record<string, string>,
  ): Promise<void> {
    const cleanUsername = giteaUsername.trim();
    if (!cleanUsername) {
      return;
    }

    const userCheck = await fetch(
      `${this.internalUrl}/api/v1/users/${encodeURIComponent(cleanUsername)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(6000),
      },
    );
    if (userCheck.ok) {
      return;
    }
    if (userCheck.status !== 404) {
      return;
    }

    let email = `${cleanUsername}@lms.edu`;
    let fullName = cleanUsername;
    try {
      const dbUser = await this.prisma.user?.findFirst?.({
        where: { giteaUsername: cleanUsername },
        select: { email: true, fullName: true },
      });
      if (dbUser?.email) {
        email = dbUser.email;
      }
      if (dbUser?.fullName) {
        fullName = dbUser.fullName;
      }
    } catch {
      // Ignore DB fallback errors
    }

    const seedPassword = process.env.LMS_SEED_PASSWORD?.trim() || DEFAULT_LMS_SEED_PASSWORD;
    await fetch(`${this.internalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: cleanUsername,
        email,
        full_name: fullName,
        password: seedPassword,
        must_change_password: false,
        visibility: 'public',
      }),
      signal: AbortSignal.timeout(8000),
    });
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
      await this.ensureLmsGiteaUserExists(cleanStudentUser, headers);
      const collaboratorResp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}/collaborators/${encodeURIComponent(cleanStudentUser)}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ permission: 'write' }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!collaboratorResp.ok && collaboratorResp.status !== 404) {
        this.logger.warn(
          `Gitea collaborator grant returned ${collaboratorResp.status} for ${cleanStudentUser}`,
        );
      }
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

    const publicCloneUrl = `${this.publicUrl}/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}.git`;
    const sshUrl =
      repoData.ssh_url ??
      `ssh://git@localhost:2222/${normalizedOrg}/${normalizedRepo}.git`;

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
