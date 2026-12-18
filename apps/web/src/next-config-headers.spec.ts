import { execFileSync } from 'node:child_process';
import path from 'node:path';

interface NextHeaderItem {
  readonly key: string;
  readonly value: string;
}

interface NextHeaderRouteRule {
  readonly source: string;
  readonly headers: ReadonlyArray<NextHeaderItem>;
}

describe('Next.js Security Headers (apps/web/next.config.mjs)', () => {
  it('applies mandatory security headers across /:path*', () => {
    const webRoot = path.resolve(__dirname, '..');
    const loaderScript = [
      "import nextConfig from './next.config.mjs';",
      "if (typeof nextConfig.headers !== 'function') {",
      "  throw new Error('nextConfig.headers() is missing');",
      '}',
      'const rules = await nextConfig.headers();',
      'process.stdout.write(JSON.stringify(rules));',
    ].join(' ');

    const rawOutput = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', loaderScript],
      {
        cwd: webRoot,
        encoding: 'utf8',
      },
    );

    const rules = JSON.parse(rawOutput) as ReadonlyArray<NextHeaderRouteRule>;
    const catchAllRule = rules.find((rule) => rule.source === '/:path*');
    expect(catchAllRule).toBeDefined();

    const headerMap = new Map<string, string>(
      (catchAllRule?.headers ?? []).map((item) => [item.key, item.value]),
    );

    expect(headerMap.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(headerMap.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headerMap.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(headerMap.get('X-DNS-Prefetch-Control')).toBe('on');
    expect(headerMap.get('Permissions-Policy')).toBe(
      'camera=(self), microphone=(self), geolocation=()',
    );
  });
});
