// Ephemeral in-memory map (NEVER written to localStorage/sessionStorage/cookies)
// scoped by `${studentId}:${assignmentId}` so one-time Gitea HTTPS tokens survive
// local workspace refresh remounts within the same authenticated session while
// being immediately wiped on account switch, logout, login, or 401 expiry.
const tokensBySessionKey = new Map<string, string>();
let activeOwnerStudentId: string | null = null;

function buildKey(studentId: string, assignmentId: string): string {
  return `${studentId}:${assignmentId}`;
}

export function clearEphemeralGitTokens(): void {
  tokensBySessionKey.clear();
  activeOwnerStudentId = null;
}

export function syncEphemeralGitTokenOwner(studentId: string | null | undefined): void {
  const cleanId = studentId?.trim() || null;
  if (cleanId !== activeOwnerStudentId) {
    tokensBySessionKey.clear();
    activeOwnerStudentId = cleanId;
  }
}

export function setEphemeralGitToken(
  studentId: string,
  assignmentId: string,
  token: string,
): void {
  const cleanId = studentId.trim();
  if (!cleanId || !assignmentId.trim() || !token) {
    return;
  }
  syncEphemeralGitTokenOwner(cleanId);
  tokensBySessionKey.set(buildKey(cleanId, assignmentId), token);
}

export function getEphemeralGitToken(
  studentId: string | null | undefined,
  assignmentId: string,
): string | null {
  const cleanId = studentId?.trim() || null;
  if (!cleanId || !assignmentId.trim()) {
    return null;
  }
  if (activeOwnerStudentId !== cleanId) {
    return null;
  }
  return tokensBySessionKey.get(buildKey(cleanId, assignmentId)) ?? null;
}

export function deleteEphemeralGitToken(
  studentId: string | null | undefined,
  assignmentId: string,
): void {
  const cleanId = studentId?.trim() || null;
  if (!cleanId || !assignmentId.trim()) {
    return;
  }
  tokensBySessionKey.delete(buildKey(cleanId, assignmentId));
}
