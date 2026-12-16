export interface GuardedUser {
  userId: string;
  userRoleId: number;
  active: boolean;
  fullName?: string;
}

/** Why this change to a user is not allowed, or null when it is. */
export function userChangeError(
  users: GuardedUser[],
  actorId: string,
  targetId: string,
  change: { userRoleId?: number; active?: boolean },
  mappings: { requesterUserId: string; approverUserId: string }[] = [],
): string | null {
  const target = users.find((user) => user.userId === targetId);
  if (!target) return null; // the update itself reports "not found"

  const deactivates = change.active === false;
  const changesRole = change.userRoleId !== undefined && change.userRoleId !== target.userRoleId;

  if (actorId === targetId) {
    if (deactivates) return "You can't deactivate your own account.";
    if (changesRole) return "You can't change your own role.";
  }

  if (deactivates) {
    const dependents = users.filter(
      (user) => user.active && user.userId !== targetId &&
        mappings.some((m) => m.approverUserId === targetId && m.requesterUserId === user.userId),
    );
    if (dependents.length) {
      const names = dependents.map((user) => user.fullName || user.userId).join(", ");
      return `This user is the approver for ${names}. Reassign them in User Approvers first.`;
    }
  }

  const losesAdmin = target.userRoleId === 1 && target.active && (deactivates || changesRole);
  const otherAdmin = users.some((user) => user.userId !== targetId && user.userRoleId === 1 && user.active);
  return losesAdmin && !otherAdmin ? "At least one active administrator is required." : null;
}
