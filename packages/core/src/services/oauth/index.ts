/**
 * OAuth 2.1 authorization server for agents (MCP authorization profile).
 * Authorization code + PKCE (S256), Client ID Metadata Documents and Dynamic Client Registration,
 * refresh token rotation with reuse detection, RFC 9207 `iss`, RFC 8707 resource binding.
 * The only way an agent gets access is a person approving it on the consent ("connecting") screen.
 */
export { OAuthError, redirectHost, registerClient, resolveClient, type Client } from './clients';
export {
  APP_LABELS, APPS, approve, checkConsentToken, consentContext, consentToken, errorRedirect, parseAuthorizeRequest, resourceMetadata, serverMetadata,
  type AgentApp, type AuthRequest, type ConsentContext,
} from './authorize';
export { accessPrincipal, mintGrant, parseBasic, prune, revoke, token, type ClientCredentials } from './token';
