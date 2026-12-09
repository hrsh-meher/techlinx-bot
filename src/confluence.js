import { convert } from 'html-to-text';
import { config } from './config.js';

function authHeader() {
  const { email, apiToken } = config.confluence;
  return 'Basic ' + Buffer.from(`${email}:${apiToken}`).toString('base64');
}

async function getJson(pathOrUrl) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${config.confluence.baseUrl}${pathOrUrl}`;
  const res = await fetch(url, {
    headers: { Authorization: authHeader(), Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Confluence ${res.status} on ${url}: ${(await res.text()).slice(0, 300)}`);
  }
  return res.json();
}

/** Map space keys -> numeric space ids (Confluence Cloud REST v2). */
export async function getSpaces(keys) {
  const json = await getJson(`/wiki/api/v2/spaces?keys=${encodeURIComponent(keys.join(','))}&limit=250`);
  return json.results.map((s) => ({ id: s.id, key: s.key, name: s.name }));
}

/** Async generator over every current page in a space, with storage-format body. */
export async function* getPagesInSpace(spaceId) {
  let next = `/wiki/api/v2/spaces/${spaceId}/pages?body-format=storage&status=current&limit=100`;
  while (next) {
    const json = await getJson(next);
    for (const page of json.results) {
      yield {
        id: page.id,
        title: page.title,
        version: page.version?.number ?? 1,
        url: `${config.confluence.baseUrl}/wiki${page._links.webui}`,
        html: page.body?.storage?.value ?? '',
      };
    }
    next = json._links?.next || null;
  }
}

/** Confluence storage HTML -> readable plain text that keeps lists/steps. */
export function storageToText(html) {
  const cleaned = html
    // macro parameters are config, not content
    .replace(/<ac:parameter[^>]*>[\s\S]*?<\/ac:parameter>/g, '')
    .replace(/<ac:image[\s\S]*?<\/ac:image>/g, '');

  return convert(cleaned, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
      { selector: 'table', format: 'dataTable' },
    ],
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const VIDEO_URL_RE =
  /https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=[\w-]+|youtu\.be\/[\w-]+|youtube\.com\/embed\/[\w-]+|loom\.com\/(?:share|embed)\/[\w-]+|vimeo\.com\/\d+|player\.vimeo\.com\/video\/\d+|[\w.-]+\.sharepoint\.com\/[^\s"'<>]+\.mp4|[\w.-]+\.sharepoint\.com\/:v:\/[^\s"'<>]+|web\.microsoftstream\.com\/video\/[\w-]+)/gi;

/** Pull tutorial video links (Loom, YouTube, Vimeo, SharePoint/Stream) out of a page. */
export function extractVideoUrls(html) {
  const decoded = html.replace(/&amp;/g, '&');
  const found = new Set();
  for (const match of decoded.matchAll(VIDEO_URL_RE)) {
    found.add(normaliseVideoUrl(match[0]));
  }
  return [...found];
}

function normaliseVideoUrl(url) {
  return url
    .replace('youtube.com/embed/', 'youtube.com/watch?v=')
    .replace('loom.com/embed/', 'loom.com/share/')
    .replace(/[).,]+$/, '');
}
