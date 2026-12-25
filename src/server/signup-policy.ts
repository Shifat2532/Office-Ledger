/**
 * Public sign-up is OFF unless ALLOW_SIGNUP is exactly "true". Production
 * deployments therefore never expose account creation by accident; enable it
 * temporarily for the first account, or in development/testing.
 */
export function signupAllowed(): boolean {
  return process.env.ALLOW_SIGNUP === "true";
}
