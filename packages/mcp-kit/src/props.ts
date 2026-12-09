/**
 * Identity stored on every OAuth grant (Access-gated `/authorize`) and handed to the MCP handler as
 * `ctx.props` for OAuth-authenticated requests (empty for the bearer bypass). No tool reads it
 * today. Extends `Record<string, unknown>` because the OAuth library's props must be a record.
 */
export interface OAuthProps extends Record<string, unknown> {
  email: string;
}
