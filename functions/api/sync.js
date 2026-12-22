const DEFAULT_SYNC_ENDPOINT = 'https://script.google.com/macros/s/AKfycbwmkRgw_-_Dog2fQgqkfycSxjc-pAXCVGe-LHzVXxTrbf9S1sElWILsgHA-5uVn04CP2g/exec';

const PROJECTS = {
  'talk.varis.kr': 'talk-1on1',
  'talkwith.varis.kr': 'talk-group',
  'team.varis.kr': 'team-group',
  'dice.varis.kr': 'dice-1on1',
  'semina.varis.kr': 'semina-1on1',
  'seminawith.varis.kr': 'semina-group',
};

function getBody(request) {
  return request.json().catch(() => ({}));
}

function validate(source, projectKey) {
  return Boolean(source && PROJECTS[source] && PROJECTS[source] === projectKey);
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const upstreamEndpoint = DEFAULT_SYNC_ENDPOINT;
  const upstreamToken = env.VARIS_SYNC_TOKEN;
  if (!upstreamEndpoint || !upstreamToken) {
    return jsonResponse({ ok: false, error: 'sync_proxy_not_configured' }, 500);
  }

  const url = new URL(request.url);
  const body = request.method === 'GET' ? {} : await getBody(request);
  const source = String(request.method === 'GET' ? url.searchParams.get('source') || '' : body.source || '');
  const projectKey = String(request.method === 'GET' ? url.searchParams.get('projectKey') || PROJECTS[source] || '' : body.projectKey || PROJECTS[source] || '');
  if (!validate(source, projectKey)) {
    return jsonResponse({ ok: false, error: 'invalid_project' }, 400);
  }

  try {
    const target = new URL(upstreamEndpoint);
    target.searchParams.set('token', upstreamToken);
    if (request.method === 'GET') {
      target.searchParams.set('action', String(url.searchParams.get('action') || 'history'));
      target.searchParams.set('source', source);
      target.searchParams.set('projectKey', projectKey);
      if (url.searchParams.get('t')) target.searchParams.set('t', String(url.searchParams.get('t')));
      if (url.searchParams.get('registrationId')) target.searchParams.set('registrationId', String(url.searchParams.get('registrationId')));
    }

    const upstream = await fetch(target, {
      method: request.method === 'GET' ? 'GET' : 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: request.method === 'GET' ? undefined : JSON.stringify({ ...body, token: upstreamToken }),
    });
    const text = await upstream.text();
    let payload;
    try { payload = JSON.parse(text); } catch (error) { payload = { ok: false, error: 'invalid_upstream_response' }; }
    return jsonResponse(payload, upstream.status);
  } catch (error) {
    return jsonResponse({ ok: false, error: 'sync_upstream_unreachable' }, 502);
  }
}

