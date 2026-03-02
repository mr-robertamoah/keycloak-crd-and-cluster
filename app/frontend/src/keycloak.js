import Keycloak from 'keycloak-js'

// KEYCLOAK_URL is injected at build time via Vite's define.
// In production (Docker/k8s) it's replaced with the actual ingress URL.
// In dev it falls back to localhost.
const KEYCLOAK_URL = window.KEYCLOAK_URL || 'http://keycloak.local'

const keycloak = new Keycloak({
  url:      KEYCLOAK_URL,
  realm:    'notes-app',
  clientId: 'notes-frontend',
})

let _init = null

export function initKeycloak() {
  if (_init) return _init
  _init = keycloak.init({
    onLoad:           'check-sso',
    pkceMethod:       'S256',
    checkLoginIframe: false,
    silentCheckSsoRedirectUri: window.location.origin + '/silent-check-sso.html',
  })
  keycloak.onTokenExpired = () =>
    keycloak.updateToken(70).catch(() => keycloak.logout())
  return _init
}

export const login       = () => keycloak.login()
export const logout      = () => keycloak.logout({ redirectUri: window.location.origin })
export const getToken    = () => keycloak.token
export const isLoggedIn  = () => !!keycloak.token
export const getUserInfo = () => {
  if (!keycloak.tokenParsed) return null
  return {
    id:       keycloak.tokenParsed.sub,
    username: keycloak.tokenParsed.preferred_username,
    email:    keycloak.tokenParsed.email,
  }
}