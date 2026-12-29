// Cloudflare Pages Function: GET /?lang=vi|zh
// The home page is translated in the browser, so the static HTML always says English and points
// its canonical at "/". Google then folds /?lang=vi and /?lang=zh into the English page and ignores
// the hreflang alternates. This rewrites the head on the server so each language is its own page.
// Keep TITLE/DESCRIPTION in step with __title/__description in docs/assets/js/i18n-home.js.
const LANGS = {
  vi: {
    html: 'vi',
    locale: 'vi_VN',
    title: 'Sameko Dev C++ | Tải miễn phí IDE C++ cho lập trình thi đấu',
    description: 'Sameko Dev C++ là IDE C++ miễn phí, mã nguồn mở cho lập trình thi đấu trên Windows, Linux và macOS, tích hợp sẵn GCC 16, clangd, GDB, test case và theme.',
  },
  zh: {
    html: 'zh-CN',
    locale: 'zh_CN',
    title: 'Sameko Dev C++ | 免费下载，面向竞技编程的 C++ IDE',
    description: 'Sameko Dev C++ 是一款免费开源、面向竞技编程的 C++ IDE，支持 Windows、Linux 和 macOS，内置 GCC 16、clangd、GDB、测试用例和主题。',
  },
};

export async function onRequestGet({ request, next }) {
  const response = await next();
  const lang = LANGS[new URL(request.url).searchParams.get('lang')];
  const type = response.headers.get('content-type') || '';
  if (!lang || !type.includes('text/html')) return response;

  const self = `https://sameko.dev/?lang=${new URL(request.url).searchParams.get('lang')}`;
  const setContent = (value) => ({ element(el) { el.setAttribute('content', value); } });
  return new HTMLRewriter()
    .on('html', { element(el) { el.setAttribute('lang', lang.html); } })
    .on('title', { element(el) { el.setInnerContent(lang.title); } })
    .on('link[rel="canonical"]', { element(el) { el.setAttribute('href', self); } })
    .on('meta[name="description"]', setContent(lang.description))
    .on('meta[property="og:description"]', setContent(lang.description))
    .on('meta[name="twitter:description"]', setContent(lang.description))
    .on('meta[property="og:title"]', setContent(lang.title))
    .on('meta[name="twitter:title"]', setContent(lang.title))
    .on('meta[property="og:url"]', setContent(self))
    .on('meta[property="og:locale"]', setContent(lang.locale))
    .on('meta[property="og:locale:alternate"]', { element(el) { if (el.getAttribute('content') === lang.locale) el.setAttribute('content', 'en_US'); } })
    .transform(response);
}
