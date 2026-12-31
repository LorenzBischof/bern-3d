// Takes what the map's feedback form sends (viewer/feedback.js) and opens a GitHub issue with it, as a
// GitHub App. It runs as a Cloudflare Worker (docs/feedback.md).
import { sign } from 'node:crypto';

const LONGEST = 500;    // characters, as the form's maxlength
const PER_DAY = 30;     // issues, from everyone together: what gets past the other checks stays few enough to delete by hand
// what a view link has after the # (viewer/main.js); anything else is left out of the issue, where it could be read as text
const OPTIONS = {
  cam: /^-?\d{1,6}(\.\d{1,2})?(,-?\d{1,6}(\.\d{1,2})?){5}$/,
  date: /^\d{4}-\d\d-\d\d$/,
  time: /^\d\d:\d\d:\d\d$/,
  hold: /^1?$/,
  weather: /^(rain|snow|none)$/,
  transit: /^off$/,
};

export default {
  async fetch(request, env) {
    const { origin } = new URL(env.SITE);
    const reply = (status, body) => Response.json(body, { status, headers: { 'access-control-allow-origin': origin } });
    if (request.headers.get('origin') !== origin) return reply(403, { error: 'This page can’t send feedback.' });
    try {
      const { status = 201, ...body } = await take(request, env);
      return reply(status, body);
    } catch (error) {
      console.error(error);
      return reply(502, { error: 'The feedback could not be saved.' });
    }
  },
};

async function take(request, env) {
  const ip = request.headers.get('cf-connecting-ip') ?? '';
  if (!(await env.PER_MINUTE.limit({ key: ip })).success) return { status: 429, error: 'That was a lot at once. Try again in a minute.' };
  if (!(Number(request.headers.get('content-length')) <= 20000)) return { status: 413, error: 'That is too long.' };
  const form = await request.formData().catch(() => new FormData());
  const field = (name) => String(form.get(name) ?? '');
  const text = clean(field('text')), view = options(field('view'));
  if (!text || text.length > LONGEST || !view.startsWith('cam=')) return { status: 400, error: `Write something, in at most ${LONGEST} characters.` };

  const check = await json('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: field('cf-turnstile-response'), remoteip: ip }),
  });
  if (!check.success) {
    console.warn('Turnstile:', check['error-codes']);
    return { status: 403, error: 'The spam check failed. Try again.' };
  }

  const github = await installation(env);
  const latest = await github(`issues?labels=feedback&state=all&sort=created&direction=desc&per_page=${PER_DAY}`);
  if (latest.length === PER_DAY && Date.now() - Date.parse(latest.at(-1).created_at) < 86400000) {
    return { status: 503, error: 'There was too much feedback today. Try again tomorrow.' };
  }
  const issue = await github('issues', { title: title(text), body: body(text, `${env.SITE}#${view}`), labels: ['feedback'] });
  return { url: issue.html_url };
}

function options(view) {
  const asked = new URLSearchParams(view);
  return Object.keys(OPTIONS).filter((key) => OPTIONS[key].test(asked.get(key))).map((key) => `${key}=${asked.get(key)}`).join('&');
}

// Without what can't be seen, such as control characters and those that turn the writing direction: it could hide something
// from whoever reads the issue.
const clean = (text) => text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim();

function title(text) {
  const line = [...text.split('\n')[0]];
  return `Feedback: ${line.length > 60 ? `${line.slice(0, 60).join('')}…` : line.join('')}`;
}

// The text is indented into a code block, in which GitHub makes no links, pictures or mentions. It doesn't wrap lines there.
function body(text, link) {
  const block = text.replace(/(?=.{101})(.{1,100}) +/g, '$1\n').replace(/^/gm, '    ');
  return `${block}\n\n[Open the view](${link})\n\nSent anonymously with the form on the map.`;
}

async function json(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`${new URL(url).pathname}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

// Calls GitHub's API for the repository as the app installed there: GET, or POST with data.
async function installation(env) {
  const call = (token) => (path, data) => json(`https://api.github.com/repos/${env.REPOSITORY}/${path}`, signed(token, data));
  const app = appToken(env.GITHUB_CLIENT_ID, env.GITHUB_KEY);
  const { access_tokens_url: url } = await call(app)('installation');
  const { token } = await json(url, signed(app, {}));
  return call(token);
}
const signed = (token, data) => ({
  method: data ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'bern-3d-feedback' },
  body: data && JSON.stringify(data),
});

// the JSON Web Token a GitHub App signs in with
function appToken(clientId, key) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 300, iss: clientId })}`;
  return `${claims}.${sign('sha256', Buffer.from(claims), key).toString('base64url')}`;
}
