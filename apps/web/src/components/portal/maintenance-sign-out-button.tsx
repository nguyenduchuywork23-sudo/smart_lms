'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { clearEphemeralGitTokens } from '@/lib/ephemeral-git-tokens';
import { Button } from '@/components/ui/button';

export function MaintenanceSignOutButton(): React.ReactElement {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  async function handleSignOut(): Promise<void> {
    setBusy(true);
    try {
      const apiBase = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';
      await fetch(`${apiBase}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      clearEphemeralGitTokens();
      router.replace('/login');
      router.refresh();
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="secondary"
      data-testid="maintenance-sign-out-btn"
      disabled={busy}
      onClick={() => void handleSignOut()}
      className="gap-1.5"
    >
      <LogOut className="h-3.5 w-3.5" />
      {busy ? 'Signing out...' : 'Sign Out'}
    </Button>
  );
}
