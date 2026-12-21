import {
  clearEphemeralGitTokens,
  deleteEphemeralGitToken,
  getEphemeralGitToken,
  setEphemeralGitToken,
  syncEphemeralGitTokenOwner,
} from './ephemeral-git-tokens';

describe('ephemeral-git-tokens session-scoped cache', () => {
  beforeEach(() => {
    clearEphemeralGitTokens();
  });

  it('stores and retrieves tokens scoped to the active studentId + assignmentId', () => {
    setEphemeralGitToken('student-1', 'asgn-a', 'tok-1a');
    setEphemeralGitToken('student-1', 'asgn-b', 'tok-1b');

    expect(getEphemeralGitToken('student-1', 'asgn-a')).toBe('tok-1a');
    expect(getEphemeralGitToken('student-1', 'asgn-b')).toBe('tok-1b');
    expect(getEphemeralGitToken('student-2', 'asgn-a')).toBeNull();
  });

  it('wipes all cached tokens immediately when the active user changes or logs out', () => {
    setEphemeralGitToken('student-1', 'asgn-a', 'tok-1a');
    syncEphemeralGitTokenOwner('student-2');

    expect(getEphemeralGitToken('student-1', 'asgn-a')).toBeNull();
    expect(getEphemeralGitToken('student-2', 'asgn-a')).toBeNull();

    setEphemeralGitToken('student-2', 'asgn-a', 'tok-2a');
    clearEphemeralGitTokens();
    expect(getEphemeralGitToken('student-2', 'asgn-a')).toBeNull();
  });

  it('clears cached tokens when syncing to null owner or deleting a single assignment entry', () => {
    setEphemeralGitToken('student-1', 'asgn-a', 'tok-1a');
    setEphemeralGitToken('student-1', 'asgn-b', 'tok-1b');

    deleteEphemeralGitToken('student-1', 'asgn-a');
    expect(getEphemeralGitToken('student-1', 'asgn-a')).toBeNull();
    expect(getEphemeralGitToken('student-1', 'asgn-b')).toBe('tok-1b');

    syncEphemeralGitTokenOwner(null);
    expect(getEphemeralGitToken('student-1', 'asgn-b')).toBeNull();
  });
});
