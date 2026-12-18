// Вход через Google (OpenID Connect + PKCE S256), §5.2.
import { buildUrl, cleanEmail, postForm, verifyIdToken } from './common.js';

export const google = {
  id: 'google',
  name: 'Google',
  required: ['clientId', 'clientSecret'],
  defaults: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
  },

  authorizeUrl(cfg, { redirectUri, state, nonce, codeChallenge }) {
    return buildUrl(cfg.authorizeUrl, {
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
  },

  async exchange(cfg, { code, redirectUri, flow }) {
    const { json } = await postForm(cfg.tokenUrl, {
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: flow.code_verifier,
    });
    const claims = verifyIdToken(json.id_token, {
      issuers: ['https://accounts.google.com', 'accounts.google.com'],
      clientId: cfg.clientId,
      nonce: flow.nonce,
    });
    return {
      provider: 'google',
      subject: claims.sub,
      email: cleanEmail(claims.email),
      // В id_token Google email_verified — булево значение; всё прочее считаем «не подтверждена».
      emailVerified: claims.email_verified === true,
      name: typeof claims.name === 'string' ? claims.name : null,
    };
  },
};
