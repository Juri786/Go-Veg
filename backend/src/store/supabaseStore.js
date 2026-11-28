import crypto from 'node:crypto';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Supabase PostgREST adapter aligned with BE-1's schema & RPCs:
 * - public.orders (status, stock_applied)
 * - public.payments (order_id, snap_token, redirect_url, transaction_id,
 *   payment_type, transaction_status, fraud_status, gross_amount, raw_notification)
 * - public.apply_paid_order(p_order_id) RPC for idempotent PAID + stock deduction
 */
export class SupabaseStore {
  constructor(config, fetchImpl = globalThis.fetch) {
    this.rootUrl = config.supabaseUrl;
    this.baseUrl = `${config.supabaseUrl}/rest/v1`;
    this.serviceRoleKey = config.supabaseServiceRoleKey;
    this.fetch = fetchImpl;
  }

  _headers(extra = {}) {
    const isJwt = this.serviceRoleKey.split('.').length === 3;
    return {
      apikey: this.serviceRoleKey,
      ...(isJwt ? { Authorization: `Bearer ${this.serviceRoleKey}` } : {}),
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async _fetchJson(url, options = {}) {
    const res = await this.fetch(url, {
      ...options,
      headers: this._headers(options.headers),
    });

    const text = await res.text();
    const data = text ? JSON.parse(text) : null;

    if (!res.ok) {
      const err = new Error(data?.message ?? data?.msg ?? `Supabase REST error (${res.status})`);
      err.statusCode = 502;
      throw err;
    }

    return data;
  }

  async _request(pathWithQuery, options = {}) {
    return await this._fetchJson(`${this.baseUrl}${pathWithQuery}`, options);
  }

  async _resolveOrderUserId(userId) {
    if (userId && UUID_REGEX.test(userId)) {
      const matching = await this._request(
        `/profiles?id=eq.${encodeURIComponent(userId)}&select=id&limit=1`,
      );
      if (matching?.[0]?.id) return matching[0].id;
    }

    const existing = await this._request('/profiles?select=id&limit=1');
    if (existing?.[0]?.id) return existing[0].id;

    // Seed a single sandbox tester via Supabase Auth Admin API when profiles is empty.
    let authUserId = null;
    try {
      const created = await this._fetchJson(`${this.rootUrl}/auth/v1/admin/users`, {
        method: 'POST',
        body: JSON.stringify({
          email: 'sandbox-tester@goveg.local',
          password: crypto.randomBytes(16).toString('hex'),
          email_confirm: true,
          user_metadata: { full_name: 'GoVeg Sandbox Tester' },
        }),
      });
      authUserId = created?.id ?? created?.user?.id ?? null;
    } catch {
      const list = await this._fetchJson(`${this.rootUrl}/auth/v1/admin/users?per_page=1`);
      authUserId = list?.users?.[0]?.id ?? null;
    }

    if (!authUserId) {
      const err = new Error('No Supabase profile available for order creation');
      err.statusCode = 422;
      throw err;
    }

    // Ensure profile row exists in case trigger did not populate an older auth user.
    const checkProfile = await this._request(
      `/profiles?id=eq.${encodeURIComponent(authUserId)}&select=id&limit=1`,
    );
    if (!checkProfile?.[0]?.id) {
      await this._request('/profiles', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({ id: authUserId, full_name: 'GoVeg Sandbox Tester' }),
      });
    }

    return authUserId;
  }

  async createOrder({ id, userId, grossAmount }) {
    const resolvedUserId = await this._resolveOrderUserId(userId);
    const rows = await this._request('/orders', {
      method: 'POST',
      headers: {
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        id,
        user_id: resolvedUserId,
        gross_amount: grossAmount,
        status: 'PENDING',
      }),
    });
    return rows?.[0] ?? {
      id,
      user_id: resolvedUserId,
      gross_amount: grossAmount,
      status: 'PENDING',
    };
  }

  async getOrderById(orderId) {
    const rows = await this._request(
      `/orders?id=eq.${encodeURIComponent(orderId)}&select=*&limit=1`,
    );
    return rows?.[0] ?? null;
  }

  async getPaymentByOrderId(orderId) {
    const rows = await this._request(
      `/payments?order_id=eq.${encodeURIComponent(orderId)}&select=*&limit=1`,
    );
    return rows?.[0] ?? null;
  }

  async upsertPayment(paymentInput) {
    // Only send columns defined in BE-1's public.payments table.
    const payload = {
      order_id: paymentInput.order_id,
      snap_token: paymentInput.snap_token ?? null,
      redirect_url: paymentInput.redirect_url ?? null,
      transaction_id: paymentInput.transaction_id ?? null,
      payment_type: paymentInput.payment_type ?? null,
      transaction_status: paymentInput.transaction_status ?? null,
      fraud_status: paymentInput.fraud_status ?? null,
      gross_amount: paymentInput.gross_amount ?? null,
      raw_notification: paymentInput.raw_notification ?? null,
    };

    const rows = await this._request('/payments?on_conflict=order_id', {
      method: 'POST',
      headers: {
        Prefer: 'resolution=merge-duplicates,return=representation',
      },
      body: JSON.stringify(payload),
    });

    return rows?.[0] ?? payload;
  }

  async updateOrderStatus(orderId, status) {
    if (status === 'PAID') {
      await this._request('/rpc/apply_paid_order', {
        method: 'POST',
        body: JSON.stringify({ p_order_id: orderId }),
      });
      return await this.getOrderById(orderId);
    }

    const rows = await this._request(`/orders?id=eq.${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: {
        Prefer: 'return=representation',
      },
      body: JSON.stringify({ status }),
    });

    return rows?.[0] ?? null;
  }
}
