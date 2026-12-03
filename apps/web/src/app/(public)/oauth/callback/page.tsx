import * as React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { OAuthCallbackHandler } from '@/components/auth/oauth-callback-handler';

export default function OAuthCallbackPage(): React.ReactElement {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-center text-xl">OAuth2 Single Sign-On</CardTitle>
        </CardHeader>
        <CardContent>
          <React.Suspense fallback={<div className="py-6 text-center text-sm">Verifying callback...</div>}>
            <OAuthCallbackHandler />
          </React.Suspense>
        </CardContent>
      </Card>
    </main>
  );
}
