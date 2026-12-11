/**
 * HeliosDB authentication client (/auth/v1/*)
 */

export interface AuthResponse {
  user?: {
    id: string;
    email: string;
    created_at?: string;
  };
  access_token?: string;
  refresh_token?: string;
  error?: string;
}

export class AuthClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, apiKey: string, fetchImpl?: typeof fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      h['apikey'] = this.apiKey;
      h['X-API-Key'] = this.apiKey;
    }
    return { ...h, ...extra };
  }

  async signUp(opts: { email: string; password: string; data?: Record<string, unknown> }): Promise<AuthResponse> {
    const resp = await this.fetchImpl(`${this.baseUrl}/auth/v1/signup`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(opts),
    });
    return (await resp.json()) as AuthResponse;
  }

  async signIn(opts: { email: string; password: string }): Promise<AuthResponse> {
    const resp = await this.fetchImpl(`${this.baseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(opts),
    });
    return (await resp.json()) as AuthResponse;
  }

  async refreshSession(refreshToken: string): Promise<AuthResponse> {
    const resp = await this.fetchImpl(`${this.baseUrl}/auth/v1/refresh`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    return (await resp.json()) as AuthResponse;
  }

  async signOut(refreshToken?: string, accessToken?: string): Promise<void> {
    const extra = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
    await this.fetchImpl(`${this.baseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: this.headers(extra),
      body: JSON.stringify({ refresh_token: refreshToken ?? '' }),
    });
  }

  async getUser(token: string): Promise<AuthResponse> {
    const resp = await this.fetchImpl(`${this.baseUrl}/auth/v1/user`, {
      headers: this.headers({ Authorization: `Bearer ${token}` }),
    });
    return (await resp.json()) as AuthResponse;
  }
}
