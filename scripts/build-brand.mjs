import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { SITE_CONFIG } from '../dist/assets/site-config.js';

const root = resolve(import.meta.dirname, '..');
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));

// A preview is an inspectable build, never an announcement of a new domain.
// This metadata has no influence on API origin checks or signed challenges.
export function brandMetadata(env = process.env) {
  const preview = ['preview', 'development'].includes(env.VERCEL_ENV);
  if (preview && !env.VERCEL_URL) throw new Error('Preview metadata requires the actual VERCEL_URL.');
  const url = new URL(preview && env.VERCEL_URL ? `https://${env.VERCEL_URL}` : SITE_CONFIG.publicUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Brand public URL must be a complete HTTPS origin.');
  }
  return { preview, url: url.href, title: `${SITE_CONFIG.name} — ${SITE_CONFIG.subtitle}`, description: SITE_CONFIG.description };
}

export async function buildBrand(env = process.env) {
  const metadata = brandMetadata(env);
  const file = resolve(root, 'dist/index.html');
  let html = await readFile(file, 'utf8');
  const meta = (attribute, key, value) => {
    const pattern = new RegExp(`<meta\\s+${attribute}="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`);
    const tag = `<meta ${attribute}="${key}" content="${escape(value)}">`;
    html = pattern.test(html) ? html.replace(pattern, tag) : html.replace('</head>', `${tag}\n</head>`);
  };
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escape(metadata.title)}</title>`);
  for (const [attribute, key, value] of [
    ['name','description',metadata.description], ['name','application-name',SITE_CONFIG.name], ['name','author',SITE_CONFIG.name],
    ['property','og:site_name',SITE_CONFIG.name], ['property','og:title',metadata.title], ['property','og:description',metadata.description],
    ['property','og:url',metadata.url], ['name','twitter:title',metadata.title], ['name','twitter:description',metadata.description],
    ['property','og:image',new URL(`brand/og-image.png?v=${SITE_CONFIG.assetVersion}`,metadata.url).href],
    ['name','twitter:image',new URL(`brand/og-image.png?v=${SITE_CONFIG.assetVersion}`,metadata.url).href],
    ['property','og:image:alt',`${SITE_CONFIG.name} ivory and terracotta tardigrade`], ['name','twitter:image:alt',`${SITE_CONFIG.name} ivory and terracotta tardigrade`],
    ['name','robots',metadata.preview?'noindex, nofollow, noarchive':'index, follow'],
  ]) meta(attribute,key,value);
  html = html.replace(/<meta\s+name="twitter:(?:site|creator)"[^>]*>\s*/g, '');
  html = html.replace(/<link\s+rel="canonical"[^>]*>\s*/g, '');
  if (!metadata.preview) html = html.replace('</head>', `<link rel="canonical" href="${escape(metadata.url)}">\n</head>`);
  const values = { name:SITE_CONFIG.name, slug:SITE_CONFIG.slug, subtitle:SITE_CONFIG.subtitle, tagline:SITE_CONFIG.tagline, eyebrow:`${SITE_CONFIG.name} / ${SITE_CONFIG.subtitle.toUpperCase()}` };
  for (const [key,value] of Object.entries(values)) {
    const pattern = new RegExp(`(<([a-z][a-z0-9]*)\\b[^>]*data-brand="${key}"[^>]*>)[^<]*(<\\/\\2>)`, 'gi');
    html = html.replace(pattern, (_,open,_tag,close) => `${open}${escape(value)}${close}`);
  }
  // Optional destinations have no anchors at all until a real address is set.
  const icons = {
    x:'<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.66l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z"></path></svg>',
    github:'<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.04-.02-2.05-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.11-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.65 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.62-5.48 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.9-.01 3.29 0 .32.21.7.82.58C20.57 22.3 24 17.8 24 12.5 24 5.87 18.63.5 12 .5Z"></path></svg>',
  };
  const links = [];
  for (const [key,label] of [['x','X'],['github','GitHub']]) {
    if (!SITE_CONFIG[key]) continue;
    const destination = new URL(SITE_CONFIG[key]);
    if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error(`Invalid public ${label} URL.`);
    links.push(`<a href="${escape(destination.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escape(`${SITE_CONFIG.name} on ${label}`)}"${key==='x'?' class="official-x"':''}>${icons[key]}</a>`);
  }
  html = html.replace(/<nav\b[^>]*id="social-links"[^>]*>[\s\S]*?<\/nav>/, `<nav class="links" id="social-links" aria-label="${escape(SITE_CONFIG.name)} links"${links.length?'':' hidden'}>${links.join('')}</nav>`);
  html = html.replace(/((?:src|href)="(?:\/brand\/[^"?]+|\/site\.webmanifest|\/assets\/(?:app\.js|styles\.css)))(?:\?v=[^"]*)?"/g, `$1?v=${SITE_CONFIG.assetVersion}"`);
  await writeFile(file,html);
  const manifestFile = resolve(root,'dist/site.webmanifest');
  const manifest = JSON.parse(await readFile(manifestFile,'utf8'));
  Object.assign(manifest,{name:SITE_CONFIG.name,short_name:SITE_CONFIG.name,description:`${SITE_CONFIG.subtitle}. ${SITE_CONFIG.tagline}`});
  manifest.icons = manifest.icons.map(icon => ({...icon,src:`${icon.src.split('?')[0]}?v=${SITE_CONFIG.assetVersion}`}));
  await writeFile(manifestFile,JSON.stringify(manifest,null,2)+'\n');
  await writeFile(resolve(root,'dist/robots.txt'),metadata.preview?'User-agent: *\nDisallow: /\n':`User-agent: *\nAllow: /\n\nSitemap: ${new URL('sitemap.xml',metadata.url).href}\n`);
  await writeFile(resolve(root,'dist/sitemap.xml'),`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${metadata.preview?'':`\n  <url><loc>${escape(metadata.url)}</loc><changefreq>weekly</changefreq></url>\n`}</urlset>\n`);
  return metadata;
}
