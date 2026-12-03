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

@Injectable()
export class GiteaApiService {
  private readonly logger = new Logger(GiteaApiService.name);
  private readonly internalUrl: string;
  private readonly publicUrl: string;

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

  /**
   * Resolves the bootstrapped Gitea admin token from env, `/gitea-bootstrap/gitea_token`,
   * or `SystemSetting('gitea.adminToken')`.
   */
  async resolveAdminToken(): Promise<string> {
    const envToken = process.env.GITEA_ADMIN_TOKEN?.trim();
    if (envToken && envToken.length > 0) {
      return envToken;
    }

    const bootstrapFilePath = '/gitea-bootstrap/gitea_token';
    try {
      if (fs.existsSync(bootstrapFilePath)) {
        const fileToken = fs.readFileSync(bootstrapFilePath, 'utf8').trim();
        if (fileToken.length > 0) {
          return fileToken;
        }
      }
    } catch {
      // Ignore filesystem probe failure outside container
    }

    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: 'gitea.adminToken' },
      select: { valueJson: true },
    });
    if (setting && typeof setting.valueJson === 'string' && setting.valueJson.trim().length > 0) {
      return setting.valueJson.trim();
    }
    if (
      setting &&
      setting.valueJson !== null &&
      typeof setting.valueJson === 'object' &&
      !Array.isArray(setting.valueJson)
    ) {
      const record = setting.valueJson as Record<string, unknown>;
      if (typeof record.token === 'string' && record.token.trim().length > 0) {
        return record.token.trim();
      }
    }

    return '';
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
      const token = await this.resolveAdminToken();

      if (token) {
        const [verResp, userResp] = await Promise.all([
          fetch(`${this.internalUrl}/api/v1/version`, {
            headers: { Authorization: `token ${token}` },
            signal: AbortSignal.timeout(5000),
          }),
          fetch(`${this.internalUrl}/api/v1/user`, {
            headers: { Authorization: `token ${token}` },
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
    const token = await this.resolveAdminToken();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(token ? { Authorization: `token ${token}` } : {}),
    };

    const resp = await fetch(
      `${this.internalUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      },
    );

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

    const data = (await resp.json()) as GiteaRepoApiResponse;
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
    const token = await this.resolveAdminToken();
    if (!token) {
      throw new Error('GITEA_ADMIN_TOKEN is not configured');
    }

    const headers: Record<string, string> = {
      Authorization: `token ${token}`,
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
    const token = await this.resolveAdminToken();
    if (!token) {
      throw new BadGatewayException('GITEA_ADMIN_TOKEN is not configured');
    }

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
      Authorization: `token ${token}`,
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
      const genResp = await fetch(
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
      const collaboratorResp = await fetch(
        `${this.internalUrl}/api/v1/repos/${encodeURIComponent(normalizedOrg)}/${encodeURIComponent(normalizedRepo)}/collaborators/${encodeURIComponent(input.studentGiteaUsername.trim())}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ permission: 'write' }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!collaboratorResp.ok && collaboratorResp.status !== 404) {
        this.logger.warn(
          `Gitea collaborator grant returned ${collaboratorResp.status} for ${input.studentGiteaUsername}`,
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
    const parsedBase = new URL(this.internalUrl);
    if (token) {
      const adminUser = process.env.GITEA_ADMIN_USERNAME ?? 'lms-gitea-admin';
      parsedBase.username = encodeURIComponent(adminUser);
      parsedBase.password = encodeURIComponent(token);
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
