export interface LocalTestIdentity {
  authenticated: true;
  ownerId: string;
  expiresAt?: string;
}
export function loginLocalTest(code: string, fetchImpl?: typeof fetch): Promise<LocalTestIdentity>;
