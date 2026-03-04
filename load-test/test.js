/**
 * k6 Load Test for Keycloak
 *
 * What this tests:
 *   1. Login (token endpoint) — the most expensive Keycloak operation
 *   2. Token verification (introspect endpoint)
 *   3. Full flow: login → use token → logout
 *
 * k6 concepts:
 *   - VU (Virtual User): a simulated concurrent user
 *   - iteration: one execution of the default function per VU
 *   - stages: ramp VUs up and down over time
 *   - thresholds: pass/fail criteria for the test
 *
 * Run with:
 *   k6 run --out influxdb=http://localhost:8086/k6 load-test/test.js
 *   (or without influxdb for console output only)
 */

import http    from 'k6/http'
import { check, sleep } from 'k6'
import { Counter, Rate, Trend } from 'k6/metrics'

// ── Custom metrics ────────────────────────────────────────────────────────
// These appear in the k6 output and can be pushed to Prometheus
const loginSuccess   = new Counter('login_success_total')
const loginFail      = new Counter('login_fail_total')
const loginDuration  = new Trend('login_duration_ms', true)
const tokenVerifyDur = new Trend('token_verify_duration_ms', true)
const errorRate      = new Rate('error_rate')

// ── Test configuration ────────────────────────────────────────────────────
export const options = {
  // Stages define how VUs (virtual users) ramp up and down
  // This simulates a realistic load pattern: warm up → peak → cool down
  stages: [
    { duration: '30s', target: 5  },   // Ramp up to 5 users over 30s
    { duration: '1m',  target: 10 },   // Ramp to 10 users (steady load)
    { duration: '30s', target: 20 },   // Spike to 20 users
    { duration: '1m',  target: 20 },   // Hold at 20 users
    { duration: '30s', target: 0  },   // Ramp down
  ],

  // Thresholds define pass/fail criteria
  // The test FAILS if these are not met
  thresholds: {
    // 95% of login requests must complete in under 2 seconds
    'login_duration_ms': ['p(95)<2000'],
    // Error rate must stay below 5%
    'error_rate':        ['rate<0.05'],
    // Overall HTTP failure rate
    'http_req_failed':   ['rate<0.05'],
  },
}

// ── Keycloak URL — change this when switching single vs cluster ───────────
// For single instance testing, point at keycloak-0 directly (port-forward)
// For cluster testing, point at the Service (load-balanced across all pods)
const KEYCLOAK_BASE = __ENV.KEYCLOAK_URL || 'http://keycloak.local'
const REALM         = __ENV.REALM        || 'notes-app'
const TOKEN_URL     = `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/token`
const LOGOUT_URL    = `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/logout`
const INTROSPECT_URL= `${KEYCLOAK_BASE}/realms/${REALM}/protocol/openid-connect/token/introspect`

// Test user credentials — created in the realm import
const TEST_USER     = __ENV.TEST_USER     || 'loadtest'
const TEST_PASSWORD = __ENV.TEST_PASSWORD || 'loadtest_password'
const CLIENT_ID     = __ENV.CLIENT_ID     || 'notes-frontend'

// ── Main test function ────────────────────────────────────────────────────
// k6 runs this function once per VU per iteration
export default function () {
  // ── Phase 1: Login ──────────────────────────────────────────────────────
  const loginStart = Date.now()

  const loginResp = http.post(TOKEN_URL, {
    grant_type: 'password',
    client_id:  CLIENT_ID,
    username:   TEST_USER,
    password:   TEST_PASSWORD,
  }, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    tags: { name: 'login' },
  })

  const loginMs = Date.now() - loginStart
  loginDuration.add(loginMs)

  const loginOk = check(loginResp, {
    'login status 200':      (r) => r.status === 200,
    'has access_token':      (r) => r.json('access_token') !== undefined,
    'login under 2s':        (r) => r.timings.duration < 2000,
  })

  if (loginOk && loginResp.status === 200) {
    loginSuccess.add(1)
    errorRate.add(0)
  } else {
    loginFail.add(1)
    errorRate.add(1)
    // Skip rest of iteration if login failed
    sleep(1)
    return
  }

  const accessToken = loginResp.json('access_token')

  // ── Phase 2: Token Introspection ────────────────────────────────────────
  // Simulates what a backend service does when it validates a token
  const verifyStart = Date.now()

  const introspectResp = http.post(INTROSPECT_URL, {
    client_id: CLIENT_ID,
    token:     accessToken,
  }, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    tags: { name: 'token_verify' },
  })

  tokenVerifyDur.add(Date.now() - verifyStart)

  check(introspectResp, {
    'introspect status 200': (r) => r.status === 200,
    'token is active':       (r) => r.json('active') === true,
  })

  // ── Phase 3: Logout ─────────────────────────────────────────────────────
  const refreshToken = loginResp.json('refresh_token')
  if (refreshToken) {
    http.post(LOGOUT_URL, {
      client_id:     CLIENT_ID,
      refresh_token: refreshToken,
    }, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      tags: { name: 'logout' },
    })
  }

  // Think time between iterations — simulates real user behaviour
  sleep(Math.random() * 2 + 0.5)  // 0.5–2.5 seconds
}

// ── Setup function — runs once before the test ────────────────────────────
export function setup() {
  // Verify Keycloak is reachable before starting the test
  const resp = http.get(`${KEYCLOAK_BASE}/realms/${REALM}`)
  if (resp.status !== 200) {
    throw new Error(`Keycloak not reachable at ${KEYCLOAK_BASE}. Status: ${resp.status}`)
  }
  console.log(`✓ Keycloak reachable at ${KEYCLOAK_BASE}`)
  console.log(`✓ Testing realm: ${REALM}`)
  return { startTime: new Date().toISOString() }
}

// ── Teardown function — runs once after the test ──────────────────────────
export function teardown(data) {
  console.log(`Test started at: ${data.startTime}`)
  console.log(`Test ended at:   ${new Date().toISOString()}`)
}