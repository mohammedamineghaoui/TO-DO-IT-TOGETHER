let csrf = '';
export function setCsrf(value) { csrf = value; }

function decoded(data, ok, status) {
  if (ok) return data;
  throw Object.assign(new Error(data?.error || 'The request failed. Try again.'), { status });
}

export async function api(path, options = {}) {
  const method = options.method ?? 'GET';
  const headers = method === 'GET' ? {} : { 'X-CSRF-Token': csrf };
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(path, { method, headers, body, signal: options.signal });
  return decoded(await response.json().catch(() => null), response.ok, response.status);
}

export function upload(path, method, body, progress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, path);
    request.setRequestHeader('X-CSRF-Token', csrf);
    request.upload.onprogress = event => {
      if (event.lengthComputable) progress(event.loaded / event.total);
    };
    request.onerror = () => reject(new Error('Upload interrupted. Try again.'));
    request.onload = () => {
      try {
        resolve(decoded(JSON.parse(request.responseText), request.status >= 200 && request.status < 300, request.status));
      } catch (error) { reject(error); }
    };
    request.send(body);
  });
}
