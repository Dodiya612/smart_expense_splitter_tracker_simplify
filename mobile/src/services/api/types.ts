/**
 * Shared API contract types.
 *
 * Aligned with the FastAPI backend authentication engine and error envelopes.
 */

/** Authenticated user profile. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

/** Credentials submitted for user login. */
export interface LoginCredentials {
  email: string;
  password: string;
}

/** Payload submitted for user registration. */
export interface SignupPayload {
  name: string;
  email: string;
  password: string;
}

/** JWT and refresh token bundle returned on authentication. */
export interface TokenBundle {
  accessToken: string;
  refreshToken: string;
  tokenType?: string;
  expiresIn?: number;
}

/** Payload submitted for refresh token rotation. */
export interface RefreshTokenPayload {
  refreshToken: string;
}

/** Payload submitted for logout. */
export interface LogoutPayload {
  refreshToken?: string;
}

/**
 * Authentication response from login or signup.
 * Includes user profile and token bundle.
 */
export interface AuthResponse {
  user: AuthUser;
  tokens?: TokenBundle;
}

/**
 * Payload for POST /api/v1/auth/google (T-75): the Google ID token and the random nonce
 * the app put in the Google request (the backend checks the token's nonce claim). Never
 * logged or cached.
 */
export interface GoogleSignInPayload {
  idToken: string;
  nonce?: string;
}

/** Payload for POST /api/v1/auth/change-password (T-50). Never logged or cached. */
export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
  confirmNewPassword: string;
}

/**
 * Response of POST /api/v1/auth/change-password (T-50). `tokens` replace this device's
 * stored pair: the previous access token stops working once the password changes.
 */
export interface ChangePasswordResponse {
  message: string;
  tokens: TokenBundle;
  revokedSessions: number;
}

/** Payload for POST /api/v1/auth/reset-password (US-04). Never logged or cached. */
export interface ResetPasswordPayload {
  token: string;
  newPassword: string;
}

/** Plain `{ message }` answer (forgot and reset password, US-04). */
export interface MessageResponse {
  message: string;
}

/** Standard validation error detail item. */
export interface ApiErrorDetail {
  loc?: (string | number)[];
  msg?: string;
  type?: string;
}

/** Standard client error representation for API failures. */
export class ApiError extends Error {
  readonly code: string;
  readonly isRetryable: boolean;
  readonly detail?: ApiErrorDetail[] | null;

  constructor(
    code: string,
    message: string,
    isRetryable = false,
    detail: ApiErrorDetail[] | null = null
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.isRetryable = isRetryable;
    this.detail = detail;
  }
}

/**
 * The single client interface satisfied by both the mock implementation and
 * the FastAPI client. Screens and auth providers interact with this abstraction.
 */
export interface ApiClient {
  login(credentials: LoginCredentials): Promise<AuthResponse>;
  signup(payload: SignupPayload): Promise<AuthResponse>;
  /** T-75: exchange a Google ID token for the app's own token pair (same as login). */
  googleSignIn(payload: GoogleSignInPayload): Promise<AuthResponse>;
  refresh(payload: RefreshTokenPayload): Promise<TokenBundle>;
  logout(payload?: LogoutPayload, accessToken?: string | null): Promise<void>;
  me(accessToken?: string | null): Promise<AuthUser>;
  /** T-50: verifies the current password server side, then signs out every other device. */
  changePassword(payload: ChangePasswordPayload): Promise<ChangePasswordResponse>;
  /** US-04: always the same generic answer, whether or not the account exists. */
  forgotPassword(email: string): Promise<MessageResponse>;
  /** US-04: sets a new password with an emailed reset link (signed out). */
  resetPassword(payload: ResetPasswordPayload): Promise<MessageResponse>;
  get<T>(endpoint: string): Promise<T>;
  post<T>(endpoint: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T>(endpoint: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  put<T>(endpoint: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  delete<T>(endpoint: string, headers?: Record<string, string>): Promise<T>;
}
