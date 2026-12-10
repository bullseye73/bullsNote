import fs from 'fs';
import http from 'http';
import { createRequire } from 'module';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatClipMarkdown, parseTagsInput } from '../../../extension/src/clipperClient';
import {
  extractKeywordTags,
  summarizeExtractedPage,
  summarizePageAsMarkdown,
} from '../../../extension/src/aiHelper';
import { detectPageType } from '../../../extension/src/pageExtractor';

const require = createRequire(import.meta.url);
const bridge = require('../../../electron/clipper-bridge.js') as {
  MAX_BODY_BYTES: number;
  startClipperBridge: (
    getMainWindow: () => { isDestroyed: () => boolean; webContents: { send: (ch: string, data: unknown) => void } } | null,
    options?: { port?: number; token?: string; version?: string },
  ) => Promise<{ running: boolean; port: number | null; url: string | null; token: string | null; version: string }>;
  stopClipperBridge: () => Promise<void>;
  getClipperInfo: () => { running: boolean; port: number | null; url: string | null; token: string | null; version: string };
  validateClipPayload: (raw: unknown) => { ok: boolean; error?: string; payload?: Record<string, unknown> };
};

function httpRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

describe('clipperClient helpers', () => {
  it('formatClipMarkdown은 제목, URL, 본문, 태그를 마크다운으로 포맷한다', () => {
    const md = formatClipMarkdown({
      mode: 'note',
      title: 'BullsNote 문서',
      url: 'https://example.com/docs',
      content: '핵심 내용 요약입니다.',
      tags: ['web-clip', '#참고', 'web-clip'],
    });

    expect(md).toContain('### [BullsNote 문서](https://example.com/docs)');
    expect(md).toContain('출처: https://example.com/docs');
    expect(md).toContain('핵심 내용 요약입니다.');
    expect(md).toContain('#web-clip #참고');
  });

  it('parseTagsInput은 공백과 쉼표, # 접두사를 정규화한다', () => {
    expect(parseTagsInput('#개발, 리액트  #개발  notes')).toEqual(['개발', '리액트', 'notes']);
  });
});

describe('aiHelper (extractKeywordTags & summarizePageAsMarkdown)', () => {
  it('extractKeywordTags는 불용어/조사를 제외하고 제목·본문 핵심 키워드 태그를 추출한다', () => {
    const tags = extractKeywordTags(
      'React 상태관리와 TypeScript 성능 최적화 가이드',
      'React 애플리케이션에서 TypeScript 타입 안정성과 상태관리 성능 최적화는 매우 중요합니다. React와 TypeScript를 함께 사용하면 유지보수가 쉬워집니다.',
      5,
    );
    expect(tags.length).toBeGreaterThanOrEqual(3);
    expect(tags.length).toBeLessThanOrEqual(5);
    expect(tags).toContain('React');
    expect(tags).toContain('TypeScript');
    for (const tag of tags) {
      expect(tag).not.toMatch(/\s/);
      expect(tag).not.toMatch(/^#/);
    }
  });

  it('summarizePageAsMarkdown은 Chrome AI가 없을 때 로컬 마크다운 요약과 키워드 태그를 반환한다', async () => {
    const result = await summarizePageAsMarkdown(
      'BullsNote 웹 클리퍼 업데이트',
      'BullsNote 웹 클리퍼는 브라우저에서 웹 문서를 마크다운으로 빠르게 저장할 수 있는 확장 프로그램입니다. 사이드패널에서 핵심 요약과 키워드 태그를 자동으로 생성합니다. 로컬 큐 기능을 통해 앱이 꺼져 있어도 안전하게 보관됩니다.',
    );

    expect(result.engine).toBe('fallback');
    expect(result.markdown).toContain('## 핵심 요약');
    expect(result.markdown).toContain('- ');
    expect(result.tags.length).toBeGreaterThanOrEqual(3);
    expect(result.tags.length).toBeLessThanOrEqual(5);
    expect(result.tags).toContain('BullsNote');
  });

  it('summarizePageAsMarkdown은 customInstructions를 Summarizer context 및 LanguageModel system 프롬프트에 전달하고 지침 에코를 거부한다', async () => {
    const g = globalThis as Record<string, unknown>;
    const origSummarizer = g.Summarizer;
    const origLanguageModel = g.LanguageModel;

    const customInstructions = '- 수치와 실행 포인트를 우선으로 3줄 요약하세요.';

    try {
      const summarizeMock = vi.fn().mockResolvedValue('- 핵심 수치 42% 개선\n- 즉시 배포 가능');
      g.Summarizer = {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockResolvedValue({
          summarize: summarizeMock,
          destroy: vi.fn(),
        }),
      };

      const sumRes = await summarizePageAsMarkdown(
        '성능 개선 보고서',
        '이번 릴리스에서는 렌더링 속도가 42% 개선되었습니다. 바로 배포를 진행할 수 있습니다.',
        customInstructions,
      );
      expect(sumRes.engine).toBe('chrome-ai');
      expect(summarizeMock).toHaveBeenCalledWith(expect.any(String), {
        context: customInstructions,
      });

      delete g.Summarizer;
      const lmCreateMock = vi.fn().mockResolvedValue({
        prompt: vi.fn().mockResolvedValue('- 수치와 실행 포인트를 우선으로 3줄 요약하세요.'),
        destroy: vi.fn(),
      });
      g.LanguageModel = {
        availability: vi.fn().mockResolvedValue('available'),
        create: lmCreateMock,
      };

      const echoRes = await summarizePageAsMarkdown(
        '성능 개선 보고서',
        '이번 릴리스에서는 렌더링 속도가 42% 개선되었습니다. 바로 배포를 진행할 수 있습니다.',
        customInstructions,
      );

      expect(lmCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          initialPrompts: [
            expect.objectContaining({
              role: 'system',
              content: expect.stringContaining(customInstructions),
            }),
          ],
        }),
      );
      expect(echoRes.engine).toBe('fallback');
      expect(echoRes.markdown).toContain('## 핵심 요약');
    } finally {
      if (origSummarizer === undefined) delete g.Summarizer;
      else g.Summarizer = origSummarizer;
      if (origLanguageModel === undefined) delete g.LanguageModel;
      else g.LanguageModel = origLanguageModel;
    }
  });
});

describe('extension version sync', () => {
  it('extension/package.json과 extension/manifest.json의 버전이 0.3.0으로 일치한다', () => {
    const extDir = path.resolve(__dirname, '../../../extension');
    const pkg = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8')) as { version: string };
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')) as { version: string };

    expect(pkg.version).toBe('0.3.0');
    expect(manifest.version).toBe(pkg.version);
  });
});

describe('pageExtractor & page-type-aware aiHelper', () => {
  it('detectPageType은 도메인, 메타, 스키마, 본문 신호로 shopping/news/blog/general을 정확히 판별한다', () => {
    expect(detectPageType({ url: 'https://www.coupang.com/vp/products/123' })).toBe('shopping');
    expect(detectPageType({ url: 'https://smartstore.naver.com/store/products/456' })).toBe('shopping');
    expect(detectPageType({ url: 'https://example.com/item', ogType: 'product' })).toBe('shopping');
    expect(detectPageType({ url: 'https://example.com/item', hasProductSchema: true })).toBe('shopping');
    expect(
      detectPageType({
        url: 'https://unknown-shop.example.com',
        textSample: '인기 상품 장바구니 담기 구매하기 29,000원',
      }),
    ).toBe('shopping');

    expect(detectPageType({ url: 'https://n.news.naver.com/mnews/article/001/0001' })).toBe('news');
    expect(detectPageType({ url: 'https://example.com/report', hasArticleSchema: true })).toBe('news');
    expect(
      detectPageType({
        url: 'https://local.example.com/view',
        textSample: '홍길동 기자 입력 2026.12.08 경제 브리핑 내용입니다.',
      }),
    ).toBe('news');

    expect(detectPageType({ url: 'https://velog.io/@dev/typescript-tips' })).toBe('blog');
    expect(detectPageType({ url: 'https://myblog.tistory.com/12' })).toBe('blog');
    expect(detectPageType({ url: 'https://example.com/essay', ogType: 'article' })).toBe('blog');

    expect(detectPageType({ url: 'https://example.com/about' })).toBe('general');
  });

  it('extractKeywordTags는 UI/쇼핑/뉴스 불용어와 숫자·가격 토큰을 제거하고 extraKeywords를 우선 반영한다', () => {
    const tags = extractKeywordTags(
      '로그인 장바구니 무료배송 노이즈캔슬링 무선헤드폰 할인 쿠폰',
      '12,900원 100% 2026 무단전재 재배포 금지 기자 입력 더보기 read more cart price free 노이즈캔슬링 블루투스 배터리',
      5,
      ['오디오', '로그인', '무료배송'],
    );

    expect(tags).toContain('오디오');
    expect(tags).toContain('노이즈캔슬링');
    expect(tags).toContain('무선헤드폰');
    for (const forbidden of [
      '로그인',
      '장바구니',
      '무료배송',
      '할인',
      '쿠폰',
      '12900원',
      '100',
      '2026',
      '무단전재',
      '재배포',
      '금지',
      '기자',
      '입력',
      'read',
      'more',
      'cart',
      'price',
      'free',
    ]) {
      expect(tags).not.toContain(forbidden);
    }
  });

  it('summarizeExtractedPage는 shopping 페이지에서 주요 상품 TOP 5를 마크다운으로 포맷한다', async () => {
    const result = await summarizeExtractedPage({
      title: '무선 키보드 인기 순위',
      url: 'https://www.coupang.com/np/search?q=keyboard',
      description: '가성비 좋은 기계식 무선 키보드 추천 목록입니다.',
      keywords: ['기계식키보드', '무선키보드', '장바구니'],
      pageType: 'shopping',
      text: '무선 키보드 검색 결과입니다.',
      headings: [],
      products: [
        { name: '키크론 K2 Pro', price: '139,000원', extra: '로켓배송', url: 'https://coupang.com/1' },
        { name: '로지텍 MX Keys', price: '149,000원', extra: '★4.9' },
        { name: '앱코 K660', price: '49,000원' },
        { name: '레오폴드 FC750R', price: '155,000원' },
        { name: '한성 GK898B', price: '129,000원' },
        { name: '제외될 6번째 상품', price: '99,000원' },
      ],
    });

    expect(result.pageType).toBe('shopping');
    expect(result.markdown).toContain('### 🛍️ 주요 상품 TOP 5');
    expect(result.markdown).toContain('1. **키크론 K2 Pro** — 139,000원 (로켓배송) · [링크](https://coupang.com/1)');
    expect(result.markdown).toContain('5. **한성 GK898B** — 129,000원');
    expect(result.markdown).not.toContain('제외될 6번째 상품');
    expect(result.tags).toContain('기계식키보드');
    expect(result.tags).not.toContain('장바구니');
  });

  it('summarizeExtractedPage는 news와 blog 페이지에 맞는 전용 마크다운 섹션을 생성한다', async () => {
    const newsRes = await summarizeExtractedPage({
      title: '국내 AI 반도체 투자 확대 발표',
      url: 'https://n.news.naver.com/mnews/article/001/123',
      pageType: 'news',
      text: [
        '정부가 차세대 AI 반도체 연구개발 예산을 30% 확대한다고 밝혔습니다.',
        '국내 팹리스 기업들과의 공동 프로젝트를 통해 생태계를 강화할 계획입니다.',
        '무단 전재 및 재배포 금지 Copyright BullsNews',
      ].join('\n\n'),
      headings: [],
      products: [],
    });

    expect(newsRes.pageType).toBe('news');
    expect(newsRes.markdown).toContain('## 📰 뉴스 요약');
    expect(newsRes.markdown).toContain('### 📌 주요 본문 정리');
    expect(newsRes.markdown).not.toContain('무단 전재');

    const blogRes = await summarizeExtractedPage({
      title: 'TypeScript 5.6 마이그레이션 후기',
      url: 'https://velog.io/@dev/ts-5-6',
      pageType: 'blog',
      text: 'TypeScript 5.6으로 업그레이드하면서 겪은 타입 체크 개선 사항을 공유합니다. 빌드 속도가 18% 빨라졌습니다.',
      headings: ['빌드 속도 개선', '엄격한 null 체크 대응'],
      products: [],
    });

    expect(blogRes.pageType).toBe('blog');
    expect(blogRes.markdown).toContain('## ✍️ 블로그 요약');
    expect(blogRes.markdown).toContain('### 📚 본문 주요 내용');
    expect(blogRes.markdown).toContain('- 빌드 속도 개선');
    expect(blogRes.markdown).toContain('- 엄격한 null 체크 대응');
  });

  it('summarizeExtractedPage는 news/blog 본문에서 광고·프로모션·관련기사 보일러플레이트 라인을 제거한다', async () => {
    const newsRes = await summarizeExtractedPage({
      title: '차세대 배터리 기술 동향',
      url: 'https://n.news.naver.com/mnews/article/001/999',
      pageType: 'news',
      text: [
        '전고체 배터리 상용화가 2027년으로 앞당겨질 전망입니다.',
        '국내 주요 배터리 3사는 파일럿 라인 구축에 투자를 집중하고 있습니다.',
        '지금 바로 구독하기를 누르고 최신 뉴스를 받아보세요.',
        '관련 기사: 이차전지 종목 추천 TOP 5 클릭하세요',
        '스폰서 광고: 전용 할인코드 입력 시 20% 프로모션 혜택 제공',
        '무단 전재 및 재배포 금지',
      ].join('\n\n'),
      headings: [],
      products: [],
    });

    expect(newsRes.markdown).toContain('전고체 배터리 상용화가 2027년으로 앞당겨질 전망입니다.');
    expect(newsRes.markdown).not.toContain('구독하기');
    expect(newsRes.markdown).not.toContain('관련 기사');
    expect(newsRes.markdown).not.toContain('할인코드');
    expect(newsRes.markdown).not.toContain('프로모션');
    expect(newsRes.markdown).not.toContain('무단 전재');

    const blogRes = await summarizeExtractedPage({
      title: 'Vite 빌드 최적화 팁',
      url: 'https://velog.io/@dev/vite-opt',
      pageType: 'blog',
      text: [
        'Vite에서 청크 분리를 설정하면 초기 로딩 속도를 크게 줄일 수 있습니다.',
        '인기 기사 모음과 추천 기사를 지금 바로 확인하고 클릭하세요.',
        '이 글은 제휴 마케팅 광고 및 스폰서 후원을 포함합니다.',
      ].join('\n\n'),
      headings: [],
      products: [],
    });

    expect(blogRes.markdown).toContain('Vite에서 청크 분리를 설정하면 초기 로딩 속도를 크게 줄일 수 있습니다.');
    expect(blogRes.markdown).not.toContain('인기 기사');
    expect(blogRes.markdown).not.toContain('추천 기사');
    expect(blogRes.markdown).not.toContain('스폰서');
    expect(blogRes.markdown).not.toContain('제휴 마케팅');
  });
});

describe('electron/clipper-bridge.js', () => {
  afterEach(async () => {
    await bridge.stopClipperBridge();
  });

  it('validateClipPayload는 유효한 mode만 허용하고 태그를 정규화한다', () => {
    expect(bridge.validateClipPayload({ mode: 'invalid' }).ok).toBe(false);
    const valid = bridge.validateClipPayload({
      mode: 'todo',
      title: '  할일 제목  ',
      tags: ['#업무', '업무', '  중요 '],
      quickCaptureText: '내일 3시 회의',
    });
    expect(valid.ok).toBe(true);
    expect(valid.payload?.title).toBe('할일 제목');
    expect(valid.payload?.tags).toEqual(['업무', '중요']);
  });

  it('GET /health는 Origin/Token 없이도 200을 반환하고 POST /clip은 Origin 또는 X-BullsNote-Token이 없으면 403으로 차단한다', async () => {
    const info = await bridge.startClipperBridge(() => null, { port: 0, token: 'secret-token-1234', version: '2.0.3' });
    expect(info.running).toBe(true);
    const port = info.port!;

    const noHeadersHealth = await httpRequest(port, 'GET', '/health');
    expect(noHeadersHealth.status).toBe(200);
    expect(JSON.parse(noHeadersHealth.body)).toEqual({
      ok: true,
      app: 'BullsNote',
      version: '2.0.3',
      port,
    });
    expect(noHeadersHealth.headers['access-control-allow-origin']).toBeUndefined();

    const evilOriginHealth = await httpRequest(port, 'GET', '/health', { Origin: 'https://evil.example.com' });
    expect(evilOriginHealth.status).toBe(403);

    const noHeadersClip = await httpRequest(
      port,
      'POST',
      '/clip',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ mode: 'note', title: '무단 요청' }),
    );
    expect(noHeadersClip.status).toBe(403);

    const evilOriginClip = await httpRequest(
      port,
      'POST',
      '/clip',
      { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' },
      JSON.stringify({ mode: 'note', title: '무단 요청' }),
    );
    expect(evilOriginClip.status).toBe(403);

    const optionsForbidden = await httpRequest(port, 'OPTIONS', '/clip', { Origin: 'https://evil.example.com' });
    expect(optionsForbidden.status).toBe(403);
  });

  it('chrome-extension:// Origin 및 유효한 토큰 요청을 허용하고 /health와 OPTIONS를 처리한다', async () => {
    const info = await bridge.startClipperBridge(() => null, { port: 0, token: 'secret-token-1234', version: '2.0.3' });
    const port = info.port!;

    const preflight = await httpRequest(port, 'OPTIONS', '/clip', {
      Origin: 'chrome-extension://abcdefg',
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('chrome-extension://abcdefg');

    const health = await httpRequest(port, 'GET', '/health', {
      Origin: 'chrome-extension://abcdefg',
    });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({
      ok: true,
      app: 'BullsNote',
      version: '2.0.3',
      port,
    });

    const tokenHealth = await httpRequest(port, 'GET', '/health', {
      'X-BullsNote-Token': 'secret-token-1234',
    });
    expect(tokenHealth.status).toBe(200);
  });

  it('POST /clip은 mainWindow로 clipper:incoming IPC를 전달하고 창이 없으면 delivered: false를 반환한다', async () => {
    const sendMock = vi.fn();
    let currentWin: { isDestroyed: () => boolean; webContents: { send: (ch: string, data: unknown) => void } } | null = {
      isDestroyed: () => false,
      webContents: { send: sendMock },
    };

    const info = await bridge.startClipperBridge(() => currentWin, { port: 0, token: 'secret-token-1234' });
    const port = info.port!;

    const res = await httpRequest(
      port,
      'POST',
      '/clip',
      {
        Origin: 'chrome-extension://abcdefg',
        'Content-Type': 'application/json',
      },
      JSON.stringify({
        mode: 'note',
        title: '테스트 클립',
        url: 'https://example.com',
        content: '본문 내용',
        tags: ['clip'],
      }),
    );

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, delivered: true });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0]).toBe('clipper:incoming');
    expect((sendMock.mock.calls[0][1] as Record<string, unknown>).title).toBe('테스트 클립');

    currentWin = null;
    const resNoWin = await httpRequest(
      port,
      'POST',
      '/clip',
      {
        'X-BullsNote-Token': 'secret-token-1234',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ mode: 'daily', title: '데일리 메모' }),
    );
    expect(resNoWin.status).toBe(503);
    expect(JSON.parse(resNoWin.body)).toMatchObject({ ok: false, delivered: false });
  });

  it('잘못된 mode와 512KB 초과 본문을 거부한다', async () => {
    const info = await bridge.startClipperBridge(() => null, { port: 0, token: 'secret-token-1234' });
    const port = info.port!;

    const badMode = await httpRequest(
      port,
      'POST',
      '/clip',
      {
        Origin: 'chrome-extension://abcdefg',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ mode: 'unknown', title: 'x' }),
    );
    expect(badMode.status).toBe(400);

    const oversized = JSON.stringify({
      mode: 'note',
      content: 'a'.repeat(bridge.MAX_BODY_BYTES + 1024),
    });
    const tooLarge = await httpRequest(
      port,
      'POST',
      '/clip',
      {
        Origin: 'chrome-extension://abcdefg',
        'Content-Type': 'application/json',
      },
      oversized,
    );
    expect(tooLarge.status).toBe(413);
  });

  it('지정 포트가 이미 사용 중(EADDRINUSE)이면 포트 0으로 폴백한다', async () => {
    const blocker = http.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const blockerPort = (blocker.address() as { port: number }).port;

    try {
      const info = await bridge.startClipperBridge(() => null, { port: blockerPort, token: 'tok' });
      expect(info.running).toBe(true);
      expect(info.port).not.toBe(blockerPort);
      expect(info.port).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
