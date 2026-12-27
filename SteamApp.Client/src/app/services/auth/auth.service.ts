// auth.service.ts
import { Injectable, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, defer, EMPTY, Observable, Subscription } from 'rxjs';
import { catchError, finalize, tap } from 'rxjs/operators';
import * as g from '../general-data';

export interface TokenResponse {
  token: string;
  tokenType?: string;
  expiresAtUtc?: string;
}

export type ExternalProvider = 'Google' | 'Steam';

export interface ExternalEmailChallenge {
  requiresEmail: true;
  codeSent: boolean;
}

export interface MfaChallenge {
  requiresMfa: true;
  challengeId: string;
  expiresAtUtc: string;
}

export type MfaMethod = 'authenticator' | 'recovery';

export interface MfaStatus {
  enabled: boolean;
  recoveryCodesRemaining: number;
}

export interface MfaSetup {
  setupId: string;
  expiresAtUtc: string;
  manualKey: string;
  otpAuthUri: string;
}

interface MfaRecoveryCodes {
  recoveryCodes: string[];
}

export interface SignInMethods {
  hasPassword: boolean;
  providers: ExternalProvider[];
}

export interface CurrentUser {
  id: string | null;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  userName: string | null;
  email: string | null;
  phone: string | null;
  clientId: string | null;
  scope: string | null;
  roles: string[];
  isAdmin: boolean;
}

export interface UserProfile {
  id: string;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  userName: string | null;
  email: string | null;
  phone: string | null;
}

export interface UpdateUserProfileRequest {
  firstName: string | null;
  lastName: string | null;
  userName: string | null;
  email: string;
  phone: string | null;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface DeleteUserRequest {
  password: string;
}

@Injectable({ providedIn: 'root' })
export class AuthService implements OnDestroy {
  private static readonly renewalIntervalMs = 5 * 60 * 1000;
  private static readonly activityEvents: ReadonlyArray<keyof WindowEventMap> = [
    'keydown',
    'pointerdown',
    'touchstart',
    'scroll',
  ];

  private readonly tokenKey = 'access_token';
  private readonly externalProfileReturnKey = 'steamapp_external_return_to_profile';
  private accessToken: string | null = this.readPersistedToken();
  private readonly endpoint = `${g.localHost.replace(/\/$/, '')}/api/Auth/`;
  private renewalTimer: number | null = null;
  private renewalSubscription: Subscription | null = null;
  private sessionRotationPending = false;
  private renewalWindowStartedAt = 0;
  private renewalDueAt = 0;
  private lastActivityAt = 0;

  private readonly loggedInSubject =
    new BehaviorSubject<boolean>(this.hasValidToken());
  private readonly currentUserSubject =
    new BehaviorSubject<CurrentUser | null>(this.getCurrentUserFromToken());

  readonly loggedIn$ = this.loggedInSubject.asObservable();
  readonly currentUser$ = this.currentUserSubject.asObservable();

  constructor(private http: HttpClient) {
    if (!this.hasValidToken()) {
      this.clearSessionToken();
    } else {
      this.scheduleSessionRenewal();
    }

    window.addEventListener('storage', this.handleStorageEvent);
    AuthService.activityEvents.forEach(eventName =>
      window.addEventListener(eventName, this.handleUserActivity),
    );
  }

  ngOnDestroy(): void {
    window.removeEventListener('storage', this.handleStorageEvent);
    AuthService.activityEvents.forEach(eventName =>
      window.removeEventListener(eventName, this.handleUserActivity),
    );
    this.stopSessionRenewal();
  }

  login(emailOrUserName: string, password: string) {
    const url = `${this.endpoint}login`;
    return this.http.post<TokenResponse | MfaChallenge>(url, { emailOrUserName, password }).pipe(
      tap(response => {
        if ('token' in response) {
          this.storeSession(response.token, true);
        }
      }),
    );
  }

  register(
    email: string,
    userName: string | null,
    password: string,
    firstName: string | null = null,
    lastName: string | null = null,
    phone: string | null = null,
  ) {
    const url = `${this.endpoint}register`;
    return this.http.post<TokenResponse>(url, {
      firstName,
      lastName,
      email,
      phone,
      userName,
      password,
    }).pipe(
      tap(res => this.storeSession(res.token, true))
    );
  }

  exportProfile() {
    return this.http.post(`${this.endpoint}profile/export`, {}, { responseType: 'blob' });
  }

  getProfile() {
    return this.http.get<UserProfile>(`${this.endpoint}profile`).pipe(
      tap(profile => this.publishCurrentUserFromProfile(profile)),
    );
  }

  getExternalProviders() {
    return this.http.get<ExternalProvider[]>(`${this.endpoint}external/providers`);
  }

  beginExternalSignIn(provider: ExternalProvider, link = false, returnToProfile = false) {
    return this.http.post<void>(`${this.endpoint}external/${provider}/prepare`, {}, {
      params: { link },
      withCredentials: true,
    }).pipe(tap(() => {
      try {
        if (returnToProfile && !link) {
          sessionStorage.setItem(this.externalProfileReturnKey, String(Date.now()));
        } else {
          sessionStorage.removeItem(this.externalProfileReturnKey);
        }
      } catch {
        // Sign-in can still finish when browser storage is unavailable.
      }
      window.location.assign(`${this.endpoint}external/start`);
    }));
  }

  takeExternalProfileReturn(): boolean {
    try {
      const startedAt = Number(sessionStorage.getItem(this.externalProfileReturnKey));
      sessionStorage.removeItem(this.externalProfileReturnKey);
      return startedAt > Date.now() - 10 * 60 * 1000;
    } catch {
      return false;
    }
  }

  completeExternalSignIn(email?: string, code?: string) {
    return this.http.post<TokenResponse | ExternalEmailChallenge | MfaChallenge | null>(
      `${this.endpoint}external/complete`, { email, code }, { withCredentials: true },
    ).pipe(tap(response => {
      if (response && 'token' in response) {
        this.storeSession(response.token, true);
      }
    }));
  }

  verifyMfa(challengeId: string, method: MfaMethod, code: string) {
    return this.http.post<TokenResponse>(`${this.endpoint}mfa/verify`, { challengeId, method, code }).pipe(
      tap(response => this.storeSession(response.token, true)),
    );
  }

  getMfaStatus() {
    return this.http.get<MfaStatus>(`${this.endpoint}profile/mfa`);
  }

  setupMfa() {
    return this.http.post<MfaSetup>(`${this.endpoint}profile/mfa/setup`, {});
  }

  enableMfa(setupId: string, code: string) {
    const request = this.http.post<MfaRecoveryCodes & { session: TokenResponse }>(
      `${this.endpoint}profile/mfa/enable`, { setupId, code },
    );
    return this.rotateSession(request, response => response.session.token);
  }

  replaceMfaRecoveryCodes() {
    return this.http.post<MfaRecoveryCodes>(`${this.endpoint}profile/mfa/recovery-codes`, {});
  }

  disableMfa() {
    return this.rotateSession(
      this.http.delete<TokenResponse>(`${this.endpoint}profile/mfa`), response => response.token);
  }

  getSignInMethods() {
    return this.http.get<SignInMethods>(`${this.endpoint}profile/sign-in-methods`);
  }

  recordActivity(): void {
    if (document.visibilityState !== 'visible' || !this.hasRenewableSession()) {
      return;
    }

    this.lastActivityAt = Date.now();

    if (this.renewalDueAt > 0 && this.lastActivityAt >= this.renewalDueAt) {
      this.tryRenewSession();
    }
  }

  updateProfile(request: UpdateUserProfileRequest) {
    return this.http.put<UserProfile>(`${this.endpoint}profile`, request).pipe(
      tap(profile => this.publishCurrentUserFromProfile(profile)),
    );
  }

  changePassword(request: ChangePasswordRequest) {
    return this.http.put<void>(`${this.endpoint}profile/password`, request).pipe(tap(() => this.logout()));
  }

  deleteProfile(request: DeleteUserRequest) {
    return this.http.request<void>('DELETE', `${this.endpoint}profile`, { body: request }).pipe(
      tap(() => this.logout()),
    );
  }

  deleteExternalProfile() {
    return this.http.delete<void>(`${this.endpoint}profile/external`).pipe(tap(() => this.logout()));
  }

  logout(): void {
    window.dispatchEvent(new Event('steamapp:session-ending'));
    this.clearSessionToken();
    this.setSessionState(false);
  }

  expireSession(): void {
    window.dispatchEvent(new Event('steamapp:session-ending'));
    this.clearSessionToken();
    this.setSessionState(false);
  }

  getToken(): string | null {
    return this.accessToken;
  }

  hasToken(): boolean {
    return this.getToken() !== null;
  }

  isLoggedIn(): boolean {
    const loggedIn = this.hasValidToken();
    this.setSessionState(loggedIn);
    return loggedIn;
  }

  getCurrentUser(): CurrentUser | null {
    return this.currentUserSubject.value;
  }

  private hasValidToken(): boolean {
    const payload = this.getTokenPayload();
    if (!payload || typeof payload.exp !== 'number') {
      return false;
    }

    return Date.now() < payload.exp * 1000;
  }

  getTimeBeforeExpiration(): number {
    const payload = this.getTokenPayload();
    if (!payload || typeof payload.exp !== 'number') {
      return 0;
    }

    return payload.exp * 1000 - Date.now();
  }

  private storeSession(token: string, markActive = false): void {
    this.accessToken = token;
    this.persistToken(token);
    this.setSessionState(true);
    this.lastActivityAt = markActive && document.visibilityState === 'visible'
      ? Date.now()
      : 0;
    this.scheduleSessionRenewal();
  }

  private rotateSession<T>(request: Observable<T>, tokenFrom: (response: T) => string): Observable<T> {
    return defer(() => {
      const original = this.accessToken;
      this.stopSessionRenewal();
      this.sessionRotationPending = true;
      return request.pipe(
        tap(response => {
          if (this.accessToken === original) {
            this.storeSession(tokenFrom(response), true);
          }
        }),
        finalize(() => {
          this.sessionRotationPending = false;
          this.scheduleSessionRenewal();
        }),
      );
    });
  }

  private readonly handleUserActivity = (): void => {
    this.recordActivity();
  };

  private readonly handleStorageEvent = (event: StorageEvent): void => {
    if (event.key !== this.tokenKey && event.key !== null) {
      return;
    }

    this.stopSessionRenewal();
    this.accessToken = event.newValue;

    if (this.hasValidToken()) {
      this.lastActivityAt = 0;
      this.scheduleSessionRenewal();
      this.setSessionState(true);
      return;
    }

    this.accessToken = null;
    this.setSessionState(false);
  };

  private scheduleSessionRenewal(): void {
    this.clearRenewalTimer();

    if (!this.hasRenewableSession()) {
      this.renewalWindowStartedAt = 0;
      this.renewalDueAt = 0;
      return;
    }

    const issuedAt = this.readNumericClaim('iat');
    const issuedAtMs = issuedAt === null
      ? Date.now()
      : issuedAt * 1000;

    this.renewalWindowStartedAt = Date.now();
    this.renewalDueAt = Math.max(
      this.renewalWindowStartedAt,
      issuedAtMs + AuthService.renewalIntervalMs,
    );

    this.renewalTimer = window.setTimeout(
      () => this.tryRenewSession(),
      Math.max(0, this.renewalDueAt - Date.now()),
    );
  }

  private tryRenewSession(): void {
    this.clearRenewalTimer();

    if (this.sessionRotationPending || this.renewalSubscription ||
        !this.hasRenewableSession() ||
        document.visibilityState !== 'visible' ||
        this.lastActivityAt < this.renewalWindowStartedAt) {
      return;
    }

    const token = this.accessToken;
    this.renewalSubscription = this.http
      .post<TokenResponse>(`${this.endpoint}renew`, {})
      .pipe(
        tap(response => {
          if (this.accessToken === token) {
            this.storeSession(response.token);
          }
        }),
        catchError(() => {
          if (this.hasRenewableSession()) {
            this.scheduleRenewalRetry();
          }

          return EMPTY;
        }),
        finalize(() => {
          this.renewalSubscription = null;
        }),
      )
      .subscribe();
  }

  private scheduleRenewalRetry(): void {
    this.clearRenewalTimer();
    this.renewalDueAt = Date.now() + AuthService.renewalIntervalMs;
    this.renewalWindowStartedAt = Date.now();
    this.lastActivityAt = 0;
    this.renewalTimer = window.setTimeout(
      () => this.tryRenewSession(),
      AuthService.renewalIntervalMs,
    );
  }

  private hasRenewableSession(): boolean {
    return this.hasValidToken() && this.readNumericClaim('auth_time') !== null;
  }

  private readNumericClaim(claimName: string): number | null {
    const value = this.getTokenPayload()?.[claimName];

    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }

    return null;
  }

  private stopSessionRenewal(): void {
    this.clearRenewalTimer();
    this.renewalSubscription?.unsubscribe();
    this.renewalSubscription = null;
    this.renewalWindowStartedAt = 0;
    this.renewalDueAt = 0;
    this.lastActivityAt = 0;
  }

  private clearRenewalTimer(): void {
    if (this.renewalTimer !== null) {
      window.clearTimeout(this.renewalTimer);
      this.renewalTimer = null;
    }
  }

  private setSessionState(isLoggedIn: boolean): void {
    if (this.loggedInSubject.value !== isLoggedIn) {
      this.loggedInSubject.next(isLoggedIn);
    }

    const currentUser = isLoggedIn ? this.getCurrentUserFromToken() : null;
    this.currentUserSubject.next(currentUser);
  }

  private getTokenPayload(): Record<string, unknown> | null {
    const token = this.getToken();
    if (!token) {
      return null;
    }

    const [, payload] = token.split('.');
    if (!payload) {
      return null;
    }

    try {
      return JSON.parse(this.decodeBase64Url(payload)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private getCurrentUserFromToken(): CurrentUser | null {
    const payload = this.getTokenPayload();

    if (!payload || !this.hasValidToken()) {
      return null;
    }

    const id = this.readStringClaim(
      payload,
      'sub',
      'nameid',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier',
    );
    const email = this.readStringClaim(
      payload,
      'email',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
    );
    const firstName = this.readStringClaim(
      payload,
      'given_name',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
    );
    const lastName = this.readStringClaim(
      payload,
      'family_name',
      'surname',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
    );
    const userName = this.readStringClaim(
      payload,
      'preferred_username',
      'unique_name',
    );
    const phone = this.readStringClaim(
      payload,
      'phone_number',
      'phone',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/mobilephone',
    );
    const displayName = this.readStringClaim(
      payload,
      'name',
      'preferred_username',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
    );
    const clientId = this.readStringClaim(payload, 'client_id');
    const scope = this.readStringClaim(payload, 'scope');
    const roles = this.readStringArrayClaim(
      payload,
      'role',
      'roles',
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/role',
    );

    return {
      id,
      displayName: this.createDisplayName(firstName, lastName)
        ?? displayName
        ?? userName
        ?? email
        ?? clientId
        ?? id
        ?? 'User',
      firstName,
      lastName,
      userName,
      email,
      phone,
      clientId,
      scope,
      roles,
      isAdmin: this.hasRole(roles, 'Admin'),
    };
  }

  private publishCurrentUserFromProfile(profile: UserProfile): void {
    const currentUser = this.currentUserSubject.value;
    const roles = currentUser?.roles ?? [];

    this.currentUserSubject.next({
      id: profile.id,
      displayName: profile.displayName
        || this.createDisplayName(profile.firstName, profile.lastName)
        || profile.userName
        || profile.email
        || profile.id
        || 'User',
      firstName: profile.firstName,
      lastName: profile.lastName,
      userName: profile.userName,
      email: profile.email,
      phone: profile.phone,
      clientId: null,
      scope: currentUser?.scope ?? 'user',
      roles,
      isAdmin: this.hasRole(roles, 'Admin'),
    });
  }

  private createDisplayName(firstName: string | null, lastName: string | null): string | null {
    const value = [firstName, lastName]
      .map(part => part?.trim())
      .filter((part): part is string => !!part)
      .join(' ');

    return value || null;
  }

  private readStringClaim(
    payload: Record<string, unknown>,
    ...claimNames: string[]
  ): string | null {
    for (const claimName of claimNames) {
      const value = payload[claimName];

      if (typeof value === 'string' && value.trim()) {
        return value;
      }
    }

    return null;
  }

  private readStringArrayClaim(
    payload: Record<string, unknown>,
    ...claimNames: string[]
  ): string[] {
    const values: string[] = [];

    for (const claimName of claimNames) {
      const value = payload[claimName];

      if (typeof value === 'string') {
        values.push(value);
        continue;
      }

      if (Array.isArray(value)) {
        values.push(
          ...value.filter((item): item is string => typeof item === 'string'),
        );
      }
    }

    return values
      .map(value => value.trim())
      .filter((value, index, all) =>
        !!value &&
        all.findIndex(item => item.toLowerCase() === value.toLowerCase()) === index,
      );
  }

  private hasRole(roles: readonly string[], role: string): boolean {
    return roles.some(value => value.toLowerCase() === role.toLowerCase());
  }

  private decodeBase64Url(value: string): string {
    const base64 = value
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '=');

    return atob(base64);
  }

  private clearSessionToken(): void {
    this.stopSessionRenewal();
    this.accessToken = null;
    this.clearPersistedToken();
  }

  private persistToken(token: string): void {
    try {
      localStorage.setItem(this.tokenKey, token);
      sessionStorage.removeItem(this.tokenKey);
    } catch {
      // If browser storage is unavailable, keep the current tab session in memory.
    }
  }

  private readPersistedToken(): string | null {
    try {
      return localStorage.getItem(this.tokenKey);
    } catch {
      return null;
    }
  }

  private clearPersistedToken(): void {
    try {
      localStorage.removeItem(this.tokenKey);
      sessionStorage.removeItem(this.tokenKey);
    } catch {
      // Storage may be unavailable in restricted browser contexts.
    }
  }
}
