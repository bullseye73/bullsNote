export type PageType = 'shopping' | 'news' | 'blog' | 'general';

export interface ProductItem {
  name: string;
  price?: string;
  extra?: string;
  url?: string;
}

export interface ExtractedPageData {
  title: string;
  url: string;
  siteName?: string;
  description?: string;
  keywords?: string[];
  pageType: PageType;
  text: string;
  headings: string[];
  products: ProductItem[];
}

export interface RawExtractedPageData {
  title: string;
  url: string;
  siteName?: string;
  description?: string;
  keywords?: string[];
  ogType?: string;
  hasProductSchema?: boolean;
  hasArticleSchema?: boolean;
  text: string;
  headings: string[];
  products: ProductItem[];
}

export interface DetectPageTypeInput {
  url: string;
  ogType?: string;
  hasProductSchema?: boolean;
  hasArticleSchema?: boolean;
  textSample?: string;
}

const SHOPPING_DOMAINS = [
  'coupang',
  'smartstore.naver',
  'shopping.naver',
  '11st',
  'gmarket',
  'auction',
  'ssg',
  'kurly',
  'musinsa',
  'oliveyoung',
  'amazon',
  'ebay',
  'aliexpress',
];

const NEWS_DOMAINS = [
  'news.naver',
  'v.daum',
  'chosun',
  'joongang',
  'hani',
  'khan',
  'mk.co.kr',
  'hankyung',
  'zdnet',
  'bbc',
  'cnn',
  'reuters',
  'techcrunch',
];

const BLOG_DOMAINS = [
  'blog.naver',
  'tistory',
  'velog.io',
  'brunch.co.kr',
  'medium.com',
  'dev.to',
  'github.io',
  'substack.com',
  'notion.site',
];

const PRICE_PATTERN_GLOBAL = /(\d{1,3}(?:,\d{3})+원|₩\s?\d[\d,]*|\$\s?\d[\d,]*(?:\.\d{2})?)/g;

function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return (rawUrl || '').toLowerCase();
  }
}

function matchesAnyDomain(host: string, domains: string[]): boolean {
  return domains.some((domain) => host === domain || host.includes(domain));
}

export function detectPageType(input: DetectPageTypeInput): PageType {
  const host = extractHostname(input.url || '');
  const ogType = (input.ogType || '').trim().toLowerCase();
  const sample = (input.textSample || '').slice(0, 4000);

  if (
    matchesAnyDomain(host, SHOPPING_DOMAINS) ||
    ogType === 'product' ||
    Boolean(input.hasProductSchema)
  ) {
    return 'shopping';
  }

  if (matchesAnyDomain(host, NEWS_DOMAINS) || Boolean(input.hasArticleSchema)) {
    return 'news';
  }

  if (matchesAnyDomain(host, BLOG_DOMAINS)) {
    return 'blog';
  }

  if (sample) {
    const hasCart = /장바구니/.test(sample);
    const hasBuy = /구매하기/.test(sample);
    const priceMatches = sample.match(PRICE_PATTERN_GLOBAL) ?? [];
    if ((hasCart && hasBuy) || ((hasCart || hasBuy) && priceMatches.length >= 1) || priceMatches.length >= 3) {
      return 'shopping';
    }

    if (/([가-힣]{2,4}\s*기자|입력\s*20\d{2}[.\-/])/.test(sample)) {
      return 'news';
    }
  }

  if (ogType === 'article' || ogType === 'blog') {
    return 'blog';
  }

  return 'general';
}

export function finalizeExtractedPageData(
  raw: RawExtractedPageData,
  overrideType?: PageType,
): ExtractedPageData {
  const pageType =
    overrideType ??
    detectPageType({
      url: raw.url,
      ogType: raw.ogType,
      hasProductSchema: raw.hasProductSchema,
      hasArticleSchema: raw.hasArticleSchema,
      textSample: raw.text,
    });

  return {
    title: raw.title,
    url: raw.url,
    siteName: raw.siteName,
    description: raw.description,
    keywords: raw.keywords,
    pageType,
    text: raw.text,
    headings: raw.headings,
    products: raw.products,
  };
}

/**
 * chrome.scripting.executeScript({ func: extractPageInTab }) 용 100% 자체 포함(self-contained) 추출 함수.
 * 외부 import/변수를 절대 참조하지 않아야 함.
 */
export function extractPageInTab(): RawExtractedPageData {
  const getMeta = (selector: string): string =>
    document.querySelector(selector)?.getAttribute('content')?.trim() || '';

  const title = document.title?.trim() || '';
  const url = location.href;
  const siteName = getMeta('meta[property="og:site_name"]') || undefined;
  const description =
    getMeta('meta[name="description"]') ||
    getMeta('meta[property="og:description"]') ||
    undefined;
  const rawKeywords = getMeta('meta[name="keywords"]');
  const keywords = rawKeywords
    ? rawKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean)
    : undefined;
  const ogType = getMeta('meta[property="og:type"]').toLowerCase() || undefined;

  let hasProductSchema = false;
  let hasArticleSchema = false;
  const products: ProductItem[] = [];
  const seenProductNames = new Set<string>();

  const addProduct = (item: ProductItem) => {
    const cleanName = (item.name || '').replace(/\s+/g, ' ').trim();
    if (!cleanName || cleanName.length < 2) return;
    const key = cleanName.toLowerCase();
    if (seenProductNames.has(key)) return;
    seenProductNames.add(key);
    products.push({
      name: cleanName.slice(0, 120),
      ...(item.price ? { price: item.price.trim() } : {}),
      ...(item.extra ? { extra: item.extra.trim().slice(0, 80) } : {}),
      ...(item.url ? { url: item.url.trim() } : {}),
    });
  };

  const formatSchemaPrice = (priceVal: unknown, currency?: unknown): string | undefined => {
    if (priceVal === undefined || priceVal === null || priceVal === '') return undefined;
    const rawStr = String(priceVal).trim();
    const num = Number(rawStr.replace(/,/g, ''));
    const curr = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
    if (!Number.isNaN(num) && Number.isFinite(num)) {
      if (curr === 'KRW' || (!curr && num >= 100)) {
        return `${num.toLocaleString('ko-KR')}원`;
      }
      if (curr === 'USD') {
        return `$${num.toLocaleString('en-US')}`;
      }
      return curr ? `${curr} ${num.toLocaleString()}` : rawStr;
    }
    return rawStr;
  };

  const walkJsonLd = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walkJsonLd(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) {
      walkJsonLd(obj['@graph']);
    }

    const rawType = obj['@type'];
    const types = Array.isArray(rawType)
      ? rawType.map((t) => String(t))
      : typeof rawType === 'string'
        ? [rawType]
        : [];

    if (types.some((t) => /NewsArticle/i.test(t))) {
      hasArticleSchema = true;
    }

    if (types.some((t) => /^Product$/i.test(t))) {
      hasProductSchema = true;
      const offersRaw = Array.isArray(obj.offers) ? obj.offers[0] : obj.offers;
      const offers =
        offersRaw && typeof offersRaw === 'object'
          ? (offersRaw as Record<string, unknown>)
          : undefined;
      const price = formatSchemaPrice(
        offers?.price ?? offers?.lowPrice,
        offers?.priceCurrency,
      );
      const brandObj = obj.brand as Record<string, unknown> | string | undefined;
      const brandName =
        typeof brandObj === 'string'
          ? brandObj
          : brandObj && typeof brandObj.name === 'string'
            ? brandObj.name
            : undefined;
      addProduct({
        name: typeof obj.name === 'string' ? obj.name : '',
        price,
        extra: brandName,
        url: typeof obj.url === 'string' ? obj.url : undefined,
      });
    }

    if (types.some((t) => /^ItemList$/i.test(t)) && Array.isArray(obj.itemListElement)) {
      for (const el of obj.itemListElement) {
        if (!el || typeof el !== 'object') continue;
        const entry = el as Record<string, unknown>;
        const item =
          entry.item && typeof entry.item === 'object'
            ? (entry.item as Record<string, unknown>)
            : entry;
        if (typeof item.name === 'string') {
          const offersRaw = Array.isArray(item.offers) ? item.offers[0] : item.offers;
          const offers =
            offersRaw && typeof offersRaw === 'object'
              ? (offersRaw as Record<string, unknown>)
              : undefined;
          addProduct({
            name: item.name,
            price: formatSchemaPrice(offers?.price ?? offers?.lowPrice, offers?.priceCurrency),
            url: typeof item.url === 'string' ? item.url : typeof entry.url === 'string' ? entry.url : undefined,
          });
        }
      }
    }
  };

  const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
  for (const script of ldScripts) {
    try {
      const parsed = JSON.parse(script.textContent || '');
      walkJsonLd(parsed);
    } catch {
      // ignore invalid JSON-LD
    }
  }

  const priceRegex = /(\d{1,3}(?:,\d{3})+원|₩\s?\d[\d,]*|\$\s?\d[\d,]*(?:\.\d{2})?)/;
  if (products.length < 5) {
    const cardSelectors = [
      '[class*="product"]',
      '[class*="item"]',
      '[class*="goods"]',
      '[class*="deal"]',
      '[data-product-id]',
      '[data-item-id]',
    ].join(', ');
    const candidates = Array.from(document.querySelectorAll<HTMLElement>(cardSelectors)).slice(0, 80);

    for (const card of candidates) {
      if (products.length >= 5) break;
      const cardText = (card.innerText || '').trim();
      if (!cardText || cardText.length > 600) continue;
      const priceMatch = cardText.match(priceRegex);
      if (!priceMatch) continue;

      const nameEl = card.querySelector<HTMLElement>(
        '[class*="name"], [class*="title"], [class*="prd"], h2, h3, h4, a',
      );
      let name = (nameEl?.innerText || '').replace(/\s+/g, ' ').trim();
      if (!name || priceRegex.test(name) && name.length < 15) {
        const lines = cardText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length >= 3 && !priceRegex.test(l));
        name = lines[0] || '';
      }
      if (!name) continue;

      const anchor = card.matches('a[href]')
        ? (card as HTMLAnchorElement)
        : card.querySelector<HTMLAnchorElement>('a[href]');
      const href = anchor?.href && /^https?:\/\//i.test(anchor.href) ? anchor.href : undefined;

      const extraMatch = cardText.match(/(무료배송|로켓배송|★\s?[\d.]+|평점\s?[\d.]+|\d+%)/);
      addProduct({
        name,
        price: priceMatch[1],
        extra: extraMatch ? extraMatch[1] : undefined,
        url: href,
      });
    }
  }

  const selection = window.getSelection()?.toString().trim() || '';
  const root =
    document.querySelector<HTMLElement>(
      'article, main, #dic_area, .se-main-container, .post-content, .markdown-body',
    ) || document.body;

  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  let extractedText = '';

  if (root) {
    const clone = root.cloneNode(true) as HTMLElement;
    const noisySelectors = [
      'nav',
      'aside',
      'footer',
      'header',
      'script',
      'style',
      'noscript',
      'iframe',
      'form',
      'svg',
      '[role="navigation"]',
      '[role="banner"]',
      '[role="complementary"]',
      '[class*="banner"]',
      '[class*="cookie"]',
      '[class*="ad-"]',
      '[class*="ads"]',
      '[id*="ad-"]',
      '[class*="promo"]',
      '[class*="sponsor"]',
      '[class*="comment"]',
      '[class*="reply"]',
      '[class*="related"]',
      '[class*="recommend"]',
      '[class*="popular"]',
      '[class*="ranking"]',
      '[class*="trending"]',
      '[class*="more-"]',
      '[class*="sidebar"]',
      '[class*="widget"]',
      '[class*="share"]',
      '[class*="sns"]',
      '[class*="newsletter"]',
      '[class*="subscribe"]',
      '[class*="copyright"]',
    ].join(', ');

    for (const el of Array.from(clone.querySelectorAll(noisySelectors))) {
      el.remove();
    }

    const hostLower = (location.hostname || '').toLowerCase();
    const isShoppingPage =
      hasProductSchema ||
      ogType === 'product' ||
      products.length > 0 ||
      /coupang|smartstore\.naver|shopping\.naver|11st|gmarket|auction|ssg|kurly|musinsa|oliveyoung|amazon|ebay|aliexpress/i.test(
        hostLower,
      );

    if (!isShoppingPage) {
      const linkDensityCandidates = Array.from(
        clone.querySelectorAll<HTMLElement>('ul, ol, section, aside, div'),
      );
      for (let i = linkDensityCandidates.length - 1; i >= 0; i--) {
        const el = linkDensityCandidates[i];
        if (!el.isConnected) continue;
        const anchors = Array.from(el.querySelectorAll('a'));
        if (anchors.length < 3) continue;
        const totalText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!totalText) continue;
        const linkTextLen = anchors.reduce(
          (sum, a) => sum + (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().length,
          0,
        );
        if (linkTextLen / totalText.length >= 0.55) {
          el.remove();
        }
      }
    }

    for (const h of Array.from(clone.querySelectorAll<HTMLElement>('h1, h2, h3'))) {
      const hText = (h.innerText || h.textContent || '').replace(/\s+/g, ' ').trim();
      if (hText.length >= 2 && hText.length <= 160 && !seenHeadings.has(hText)) {
        seenHeadings.add(hText);
        headings.push(hText);
        if (headings.length >= 20) break;
      }
    }

    if (selection.length >= 20) {
      extractedText = selection;
    } else {
      const boilerplateLineRe =
        /무단\s*전재|재배포\s*금지|저작권자|구독하기|좋아요|공유하기|관련\s*기사|추천\s*기사|인기\s*기사|많이\s*본|광고|스폰서|제휴\s*마케팅|할인\s*코드|프로모션|쿠키\s*정책|개인정보\s*처리방침/i;
      const blocks = Array.from(
        clone.querySelectorAll<HTMLElement>('h1, h2, h3, h4, p, li, blockquote, pre'),
      )
        .map((el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim())
        .filter((line) => line.length >= 4 && !boilerplateLineRe.test(line));

      const dedupedLines: string[] = [];
      let prev = '';
      for (const line of blocks) {
        if (line !== prev) {
          dedupedLines.push(line);
          prev = line;
        }
      }

      const structuredText = dedupedLines.join('\n\n').trim();
      const rawText = (clone.innerText || clone.textContent || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !boilerplateLineRe.test(l))
        .join('\n')
        .trim();
      extractedText = structuredText.length >= 150 ? structuredText : rawText || structuredText;
    }
  } else if (selection) {
    extractedText = selection;
  }

  const cleanText = extractedText.replace(/\n{3,}/g, '\n\n').trim().slice(0, 12000);

  return {
    title,
    url,
    siteName,
    description,
    keywords,
    ogType,
    hasProductSchema,
    hasArticleSchema,
    text: cleanText,
    headings,
    products: products.slice(0, 5),
  };
}
