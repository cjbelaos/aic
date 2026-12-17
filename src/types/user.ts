export interface User {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  contactNumber: string;
  passwordHash: string;
  salt: string;
  userRoleId: number;
  departmentId: number;
  positionId: number;
  createdAt: string;
  lastLogin: string;
  signature?: string; // Drive file ID of uploaded e-Signature
  avatar?: string; // Drive file ID of the profile picture
  /**
   * When false, the user does NOT need approval: their FTI/liquidation
   * submissions auto-approve. Defaults to true (requires approval).
   */
  requiresApproval: boolean;
  /** False once deactivated: the user can no longer sign in. */
  active: boolean;
}

export interface PublicUser {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  contactNumber: string;
  userRoleId: number;
  departmentId: number;
  positionId: number;
  createdAt: string;
  lastLogin: string;
  signature?: string; // Drive file ID of uploaded e-Signature
  avatar?: string; // Drive file ID of the profile picture
  requiresApproval: boolean;
  active: boolean;
}

export interface CreateUserInput {
  username: string;
  fullName: string;
  email: string;
  contactNumber?: string;
  password: string;
  userRoleId: number;
  departmentId: number;
  positionId: number;
  signature?: string;
  requiresApproval?: boolean;
}

export interface UpdateUserInput {
  username?: string;
  fullName?: string;
  email?: string;
  contactNumber?: string;
  password?: string;
  userRoleId?: number;
  departmentId?: number;
  positionId?: number;
  signature?: string;
  avatar?: string;
  requiresApproval?: boolean;
  active?: boolean;
}

export interface SessionUser {
  userId: string;
  username: string;
  email: string;
  contactNumber?: string;
  userRoleId: number;
  departmentId: number;
  positionId: number;
  fullName: string;
  signature?: string;
  /** Fingerprint of the password this session was issued under (see passwordFingerprint). */
  pwv?: string;
}
