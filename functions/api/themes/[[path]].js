// Cloudflare Pages Function: /api/themes and everything below it. See theme-server/api.mjs.
import { handle } from '../../../theme-server/api.mjs';

export const onRequest = ({ request, env }) => handle(request, env);
